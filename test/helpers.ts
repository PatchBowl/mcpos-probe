import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StdioTarget } from '../src/types.js';

export const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const stdioServer = fileURLToPath(new URL('./server/stdio.mjs', import.meta.url));
export const cliEntry = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

/** A stdio target that starts the test server with optional flags and variant. */
export function testServer(flags: string[] = [], variant?: string): StdioTarget {
  const target: StdioTarget = { command: process.execPath, args: [stdioServer, ...flags] };
  if (variant) target.env = { TEST_SERVER_VARIANT: variant };
  return target;
}

export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mcpos-probe-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface CliRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the built CLI (dist/cli.js) and collects its output. */
export function runCli(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliEntry, ...args], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...options.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
