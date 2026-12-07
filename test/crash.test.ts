import { describe, expect, it } from 'vitest';

import { run } from '../src/check.js';
import { probe } from '../src/probe.js';
import { testServer } from './helpers.js';

describe('a crashing server', () => {
  it('reports a crash on start with its stderr and exit code 2', async () => {
    const result = await run({ server: testServer(['--crash-on-start']) });
    expect(result.status).toBe('error');
    expect(result.exitCode).toBe(2);
    expect(result.report.failure?.step).toBe('initialize');
    expect(result.report.failure?.message).toMatch(/server process exited/);
    expect(result.report.stderr).toContain('boom: TEST_API_KEY is not set');
  });

  it('times out a server that never answers initialize', async () => {
    const result = await run({
      server: testServer(['--hang-on-start']),
      timeouts: { connect: 800 },
    });
    expect(result.exitCode).toBe(2);
    expect(result.report.failure?.message).toBe('initialize timed out after 800 ms');
  });

  it('reports a command that does not exist', async () => {
    const result = await run({ server: { command: 'mcpos-probe-no-such-command-xyz' } });
    expect(result.exitCode).toBe(2);
    expect(result.report.failure?.step).toBe('initialize');
  });

  it('fails the remaining fixtures when the server dies mid run', async () => {
    const report = await probe({
      server: testServer(),
      fixtures: [
        { name: 'before', tool: 'echo', arguments: { text: 'a' } },
        { name: 'crash', tool: 'crash' },
        { name: 'after', tool: 'echo', arguments: { text: 'b' } },
      ],
      timeouts: { call: 5000 },
    });
    expect(report.ok).toBe(true);
    expect(report.fixtures.map((f) => f.passed)).toEqual([true, false, false]);
    expect(report.fixtures[1]?.error).toMatch(/server process exited|closed/i);
    expect(report.fixtures[2]?.error).toMatch(/exited before this call|closed/i);
    expect(report.stderr).toContain('crash tool called, exiting');
  });
});
