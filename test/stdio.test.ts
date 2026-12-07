import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { check, update } from '../src/check.js';
import { probe } from '../src/probe.js';
import type { Fixture } from '../src/types.js';
import { tempDir, testServer } from './helpers.js';

const fixtures: Fixture[] = [
  { name: 'echo', tool: 'echo', arguments: { text: 'hi' }, expect: { contains: ['echo: hi'] } },
  {
    name: 'add',
    tool: 'add',
    arguments: { a: 2, b: 3 },
    expect: { match: { structuredContent: { sum: 5 } } },
  },
  { name: 'fail', tool: 'fail', expect: { isError: true } },
  { name: 'clock', tool: 'now', snapshot: false, expect: { matches: ['^\\d{4}-'] } },
];

describe('probe over stdio', () => {
  it('records server info, capabilities, lists and timings', async () => {
    const report = await probe({ server: testServer(), fixtures });
    expect(report.ok).toBe(true);
    expect(report.failure).toBeUndefined();
    expect(report.transport).toBe('stdio');
    expect(report.serverInfo).toMatchObject({ name: 'probe-test-server', version: '1.2.3' });
    expect(report.protocolVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(report.capabilities?.tools).toBeDefined();
    expect(report.instructions).toBe('A server for testing mcpOS Probe.');
    expect(report.steps.map((s) => `${s.name}:${s.status}`)).toEqual([
      'initialize:ok',
      'tools/list:ok',
      'resources/list:ok',
      'prompts/list:ok',
    ]);
    for (const step of report.steps) expect(step.durationMs).toBeGreaterThanOrEqual(0);
    expect(report.tools.map((t) => t.name).sort()).toEqual([
      'add',
      'crash',
      'echo',
      'fail',
      'now',
      'slow',
    ]);
    expect(report.resources.map((r) => r.uri)).toEqual(['test://readme']);
    expect(report.prompts.map((p) => p.name)).toEqual(['greet']);
    expect(report.fixtures.map((f) => [f.name, f.passed])).toEqual([
      ['echo', true],
      ['add', true],
      ['fail', true],
      ['clock', true],
    ]);
    expect(report.stderr).toContain('probe-test-server ready on stdio');
  });

  it('reports failed expectations and unknown tools without throwing', async () => {
    const report = await probe({
      server: testServer(),
      fixtures: [
        {
          name: 'wrong text',
          tool: 'echo',
          arguments: { text: 'hi' },
          expect: { contains: ['bye'] },
        },
        { name: 'bad arguments', tool: 'add', arguments: { a: 'x' } },
        { name: 'missing tool', tool: 'nope' },
      ],
    });
    expect(report.ok).toBe(true);
    const [wrongText, badArgs, missing] = report.fixtures;
    expect(wrongText?.failures[0]).toMatch(/expected text to contain "bye"/);
    expect(badArgs?.passed).toBe(false);
    expect(missing?.failures).toEqual(['tool "nope" is not in tools/list']);
  });

  it('times out a slow call and keeps going', async () => {
    const report = await probe({
      server: testServer(),
      fixtures: [
        { name: 'slow', tool: 'slow', arguments: { ms: 5000 }, timeout: 300 },
        { name: 'after', tool: 'echo', arguments: { text: 'still here' } },
      ],
    });
    expect(report.fixtures[0]?.failures[0]).toMatch(/timed out after 300 ms/);
    expect(report.fixtures[1]?.passed).toBe(true);
  });
});

describe('check and update over stdio', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it('passes against its own snapshot and catches changes', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const snapshot = join(tmp.dir, 'snap.json');

    const written = await update({ server: testServer(), fixtures, snapshot });
    expect(written.status).toBe('pass');
    expect(written.snapshotWritten).toBe(true);

    const same = await check({ server: testServer(), fixtures, snapshot });
    expect(same.status).toBe('pass');
    expect(same.changes).toEqual([]);

    const removed = await check({ server: testServer([], 'removed'), fixtures, snapshot });
    expect(removed.status).toBe('fail');
    expect(removed.exitCode).toBe(1);
    expect(removed.changes.map((c) => `${c.kind}:${c.subject}`)).toContain('tool-removed:echo');

    const schema = await check({ server: testServer([], 'schema'), fixtures, snapshot });
    expect(schema.status).toBe('fail');
    expect(schema.changes.find((c) => c.kind === 'input-schema-changed')?.details).toContain(
      'properties.b.type: "number" -> "string"',
    );

    const added = await check({ server: testServer([], 'added'), fixtures, snapshot });
    expect(added.status).toBe('pass');
    expect(added.changes).toMatchObject([
      { kind: 'tool-added', severity: 'warning', subject: 'ping' },
    ]);

    const strict = await check({
      server: testServer([], 'added'),
      fixtures,
      snapshot,
      strict: true,
    });
    expect(strict.status).toBe('fail');
  });

  it('refuses to write a snapshot when a fixture fails, unless forced', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const snapshot = join(tmp.dir, 'snap.json');
    const broken: Fixture[] = [{ name: 'broken', tool: 'fail' }];

    const refused = await update({ server: testServer(), fixtures: broken, snapshot });
    expect(refused.status).toBe('fail');
    expect(refused.snapshotWritten).toBe(false);

    const forced = await update({ server: testServer(), fixtures: broken, snapshot, force: true });
    expect(forced.snapshotWritten).toBe(true);
    expect(forced.exitCode).toBe(1);
  });

  it('errors with exit code 2 when there is no snapshot', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const result = await check({ server: testServer(), snapshot: join(tmp.dir, 'none.json') });
    expect(result.status).toBe('error');
    expect(result.exitCode).toBe(2);
    expect(result.error).toMatch(/no snapshot at/);
  });
});
