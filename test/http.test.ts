import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { probe } from '../src/probe.js';
import { startHttpServer } from './server/server.mjs';

describe('probe over streamable HTTP', () => {
  let server: { url: string; close: () => Promise<void> };

  beforeAll(async () => {
    server = await startHttpServer({ token: 'secret' });
  });

  afterAll(async () => {
    await server.close();
  });

  it('connects with headers, lists and calls tools', async () => {
    const report = await probe({
      server: { url: server.url, headers: { 'x-test-token': 'secret' } },
      fixtures: [
        {
          name: 'add',
          tool: 'add',
          arguments: { a: 20, b: 22 },
          expect: { match: { structuredContent: { sum: 42 } } },
        },
      ],
    });
    expect(report.failure).toBeUndefined();
    expect(report.ok).toBe(true);
    expect(report.transport).toBe('http');
    expect(report.target).toBe(server.url);
    expect(report.serverInfo?.name).toBe('probe-test-server');
    expect(report.tools.length).toBe(6);
    expect(report.steps.every((s) => s.status === 'ok')).toBe(true);
    expect(report.fixtures[0]?.passed).toBe(true);
  });

  it('fails initialize when the server rejects the request', async () => {
    const report = await probe({ server: { url: server.url }, timeouts: { connect: 5000 } });
    expect(report.ok).toBe(false);
    expect(report.failure?.step).toBe('initialize');
    expect(report.failure?.message).toMatch(/x-test-token/);
  });

  it('fails initialize when nothing is listening', async () => {
    const report = await probe({
      server: { url: 'http://127.0.0.1:9/mcp' },
      timeouts: { connect: 5000 },
    });
    expect(report.ok).toBe(false);
    expect(report.failure?.step).toBe('initialize');
  });
});
