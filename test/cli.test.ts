import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli, stdioServer, tempDir } from './helpers.js';

const node = JSON.stringify(process.execPath);
const server = JSON.stringify(stdioServer);

function writeConfig(dir: string, extra = ''): void {
  writeFileSync(
    join(dir, 'probe.yaml'),
    `server:
  command: ${node}
  args: [${server}]
${extra}
fixtures:
  - tool: echo
    arguments: { text: hi }
    expect:
      contains: "echo: hi"
  - name: add sums
    tool: add
    arguments: { a: 1, b: 2 }
    expect:
      match: { structuredContent: { sum: 3 } }
`,
  );
}

describe('mcpos-probe CLI', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it('prints help and version', async () => {
    const help = await runCli(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage');
    const version = await runCli(['--version']);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('runs update then check with a probe.yaml, and writes JUnit', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeConfig(tmp.dir);

    const updated = await runCli(['update'], { cwd: tmp.dir });
    expect(updated.stderr).toBe('');
    expect(updated.code).toBe(0);
    expect(existsSync(join(tmp.dir, 'mcpos-probe.snapshot.json'))).toBe(true);

    const checked = await runCli(['check', '--junit', 'reports/junit.xml'], { cwd: tmp.dir });
    expect(checked.code).toBe(0);
    expect(checked.stdout).toContain('PASS');
    expect(checked.stdout).toContain('no changes');
    const xml = readFileSync(join(tmp.dir, 'reports', 'junit.xml'), 'utf8');
    expect(xml).toContain('<testsuites name="mcpos-probe"');
    expect(xml).toContain('<testcase name="add sums" classname="fixtures.add"');
    expect(xml).toContain('failures="0"');
  });

  it('exits 1 on a removed tool, and prints JSON', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeConfig(tmp.dir);
    expect((await runCli(['update'], { cwd: tmp.dir })).code).toBe(0);

    const result = await runCli(['check', '--json', '--junit', 'junit.xml'], {
      cwd: tmp.dir,
      env: { TEST_SERVER_VARIANT: 'removed' },
    });
    expect(result.code).toBe(1);
    const json = JSON.parse(result.stdout);
    expect(json.status).toBe('fail');
    expect(json.exitCode).toBe(1);
    expect(json.changes.map((c: { kind: string }) => c.kind)).toContain('tool-removed');
    // The echo fixture also fails, because its tool is gone.
    expect(json.report.fixtures[0].passed).toBe(false);
    const xml = readFileSync(join(tmp.dir, 'junit.xml'), 'utf8');
    expect(xml).toContain('<failure message="tool removed: echo">');
  });

  it('exits 1 on a new tool only with --strict', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeConfig(tmp.dir);
    await runCli(['update'], { cwd: tmp.dir });
    const env = { TEST_SERVER_VARIANT: 'added' };
    const loose = await runCli(['check'], { cwd: tmp.dir, env });
    expect(loose.code).toBe(0);
    expect(loose.stdout).toContain('tool added: ping');
    const strict = await runCli(['check', '--strict'], { cwd: tmp.dir, env });
    expect(strict.code).toBe(1);
  });

  it('probes a server given after -- without a config file', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const result = await runCli(['--', process.execPath, stdioServer], { cwd: tmp.dir });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('probe-test-server 1.2.3');
    expect(result.stdout).toContain('add, crash, echo, fail, now, slow');
  });

  it('exits 2 with a clear message for config errors', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeFileSync(join(tmp.dir, 'probe.yaml'), 'fixtures:\n  - tool: echo\n    argument: {}\n');
    const bad = await runCli(['check'], { cwd: tmp.dir });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('fixtures[0]: unknown key "argument" (did you mean "arguments"?)');

    const noServer = await runCli([], { cwd: tmp.dir, env: {} });
    expect(noServer.code).toBe(2);

    const badFlag = await runCli(['--bogus'], { cwd: tmp.dir });
    expect(badFlag.code).toBe(2);
    expect(badFlag.stderr).toMatch(/Unknown option '--bogus'/);

    const json = await runCli(['check', '--json'], { cwd: tmp.dir });
    expect(json.code).toBe(2);
    expect(JSON.parse(json.stdout)).toMatchObject({ status: 'error', exitCode: 2 });
  });

  it('exits 2 when the server crashes on start', async () => {
    const result = await runCli(['--', process.execPath, stdioServer, '--crash-on-start']);
    expect(result.code).toBe(2);
    expect(result.stdout).toContain('boom: TEST_API_KEY is not set');
    expect(result.stdout).toContain('ERROR');
  });
});
