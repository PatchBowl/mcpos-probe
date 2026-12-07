import { describe, expect, it } from 'vitest';

import {
  buildSnapshot,
  diffJson,
  diffSnapshots,
  type Snapshot,
  serializeSnapshot,
} from '../src/snapshot.js';
import type { ProbeReport } from '../src/types.js';

function report(overrides: Partial<ProbeReport> = {}): ProbeReport {
  return {
    ok: true,
    transport: 'stdio',
    target: 'node server.js',
    serverInfo: { name: 'demo', version: '1.0.0' },
    steps: [],
    tools: [
      {
        name: 'zeta',
        description: 'Last tool',
        inputSchema: {
          type: 'object',
          properties: { b: { type: 'string' }, a: { type: 'number' } },
          required: ['b', 'a'],
        },
        _meta: { buildId: 'abc123' },
      },
      { name: 'alpha', description: 'First tool', inputSchema: { type: 'object' } },
    ],
    resources: [],
    prompts: [],
    fixtures: [
      {
        name: 'zeta works',
        tool: 'zeta',
        passed: true,
        durationMs: 12.3,
        failures: [],
        snapshot: true,
        result: { content: [{ type: 'text', text: 'ok' }], _meta: { requestId: 'r-1' } },
      },
      {
        name: 'clock',
        tool: 'alpha',
        passed: true,
        durationMs: 1,
        failures: [],
        snapshot: false,
        result: { content: [{ type: 'text', text: new Date().toISOString() }] },
      },
    ],
    stderr: [],
    durationMs: 99,
    ...overrides,
  };
}

describe('buildSnapshot', () => {
  it('sorts tools and keys, and drops volatile fields', () => {
    const snapshot = buildSnapshot(report());
    expect(snapshot.tools.map((t) => t.name)).toEqual(['alpha', 'zeta']);
    const text = serializeSnapshot(snapshot);
    expect(text).not.toContain('_meta');
    expect(text).not.toContain('durationMs');
    expect(text).not.toContain('1.0.0');
    expect(snapshot.tools[1]?.inputSchema).toMatchObject({ required: ['a', 'b'] });
    expect(snapshot.fixtures.map((f) => f.name)).toEqual(['zeta works']);
    expect(Object.keys(JSON.parse(text))).toEqual(['fixtures', 'mcposProbeSnapshot', 'tools']);
  });

  it('is stable when the server reorders things', () => {
    const a = report();
    const b = report({ tools: [...a.tools].reverse() });
    expect(serializeSnapshot(buildSnapshot(b))).toBe(serializeSnapshot(buildSnapshot(a)));
  });
});

describe('diffJson', () => {
  it('lists changed paths', () => {
    expect(
      diffJson(
        { properties: { a: { type: 'number' } } },
        { properties: { a: { type: 'string' }, c: {} } },
      ),
    ).toEqual(['properties.a.type: "number" -> "string"', 'properties.c: (none) -> {}']);
  });
});

describe('diffSnapshots', () => {
  const saved = buildSnapshot(report());

  function changed(mutate: (s: Snapshot) => void): Snapshot {
    const copy = structuredClone(saved);
    mutate(copy);
    return copy;
  }

  it('finds nothing when nothing changed', () => {
    expect(diffSnapshots(saved, buildSnapshot(report()))).toEqual([]);
  });

  it('fails on a removed tool', () => {
    const changes = diffSnapshots(
      saved,
      changed((s) => s.tools.shift()),
    );
    expect(changes).toMatchObject([{ kind: 'tool-removed', severity: 'error', subject: 'alpha' }]);
  });

  it('fails on a changed input schema with field details', () => {
    const changes = diffSnapshots(
      saved,
      changed((s) => {
        const schema = s.tools[1]?.inputSchema as { properties: { a: { type: string } } };
        schema.properties.a.type = 'string';
      }),
    );
    expect(changes).toMatchObject([
      {
        kind: 'input-schema-changed',
        severity: 'error',
        subject: 'zeta',
        details: ['properties.a.type: "number" -> "string"'],
      },
    ]);
  });

  it('warns on a new tool, and fails with strict', () => {
    const current = changed((s) => s.tools.push({ name: 'beta', inputSchema: { type: 'object' } }));
    expect(diffSnapshots(saved, current)).toMatchObject([
      { kind: 'tool-added', severity: 'warning', subject: 'beta' },
    ]);
    expect(diffSnapshots(saved, current, { strict: true })).toMatchObject([
      { kind: 'tool-added', severity: 'error' },
    ]);
  });

  it('warns on description and fixture result changes', () => {
    const current = changed((s) => {
      if (s.tools[0]) s.tools[0].description = 'Renamed';
      if (s.fixtures[0]) s.fixtures[0].result = { content: [{ type: 'text', text: 'different' }] };
    });
    const kinds = diffSnapshots(saved, current).map((c) => `${c.kind}:${c.severity}`);
    expect(kinds).toEqual(['description-changed:warning', 'fixture-result-changed:warning']);
  });
});
