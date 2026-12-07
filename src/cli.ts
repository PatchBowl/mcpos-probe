#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { type Command, check, type RunResult, run, update } from './check.js';
import { loadConfig } from './config.js';
import { ConfigError, ExitCode, errorMessage } from './errors.js';
import { VERSION } from './probe.js';
import { renderJson } from './reporters/json.js';
import { renderJunit } from './reporters/junit.js';
import { renderTerminal, shouldColor } from './reporters/terminal.js';
import { isHttpTarget, type ServerTarget, type Timeouts } from './types.js';

const HELP = `mcpOS Probe ${VERSION}: test any MCP server from CI.

Usage
  mcpos-probe [command] [options] [-- <server command> [args...]]

Commands
  probe     Probe the server and run fixtures (default)
  check     Probe, run fixtures and compare with the saved snapshot
  update    Probe, run fixtures and write the snapshot

Server (overrides "server" in the config file)
  -- <command> [args...]   Start a stdio server, for example: -- node dist/index.js
  --url <url>              Connect to a streamable HTTP server
  -H, --header <k: v>      HTTP header, repeatable. Example: -H "Authorization: Bearer $TOKEN"
  -e, --env <KEY=VALUE>    Environment variable for a stdio server, repeatable
  --cwd <dir>              Working directory for a stdio server

Options
  -c, --config <file>      Config file (default: probe.yaml, then mcpos-probe.yaml)
  -s, --snapshot <file>    Snapshot file (default: mcpos-probe.snapshot.json)
  --strict                 check: fail on new tools and other warnings too
  --force                  update: write the snapshot even if a fixture fails
  --timeout <ms>           Timeout for every step (connect, each list, each call)
  --json                   Print the result as JSON instead of text
  --junit <file>           Also write a JUnit XML report to <file>
  --no-color               Disable colours (NO_COLOR and FORCE_COLOR also work)
  -h, --help               Show this help
  -v, --version            Show the version

Exit codes
  0  everything passed
  1  a fixture failed or the snapshot check failed
  2  the probe could not run (config error, server failed to start, timeout)

Docs: https://github.com/PatchBowl/mcpos-probe#readme
`;

const COMMANDS: readonly Command[] = ['probe', 'check', 'update'];

interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  color: boolean;
}

function parseKeyValue(raw: string, separator: string, flag: string): [string, string] {
  const index = raw.indexOf(separator);
  if (index <= 0) {
    throw new ConfigError(
      `${flag} expects ${separator === '=' ? 'KEY=VALUE' : '"Name: value"'}, got ${JSON.stringify(raw)}`,
    );
  }
  return [raw.slice(0, index).trim(), raw.slice(index + 1).trim()];
}

function parseMs(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(
      `--timeout expects a positive number of milliseconds, got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}

/** Runs the CLI with the given arguments and returns the exit code. */
async function main(argv: string[], io: CliIo): Promise<number> {
  let json = argv.includes('--json');
  try {
    const { values, tokens } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      tokens: true,
      options: {
        config: { type: 'string', short: 'c' },
        url: { type: 'string' },
        header: { type: 'string', short: 'H', multiple: true },
        env: { type: 'string', short: 'e', multiple: true },
        cwd: { type: 'string' },
        snapshot: { type: 'string', short: 's' },
        strict: { type: 'boolean' },
        force: { type: 'boolean' },
        timeout: { type: 'string' },
        json: { type: 'boolean' },
        junit: { type: 'string' },
        'no-color': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
    json = values.json === true;

    if (values.help) {
      io.stdout(HELP);
      return ExitCode.Pass;
    }
    if (values.version) {
      io.stdout(`${VERSION}\n`);
      return ExitCode.Pass;
    }

    const terminator = tokens.findIndex((t) => t.kind === 'option-terminator');
    const before = tokens.filter(
      (t, i): t is Extract<typeof t, { kind: 'positional' }> =>
        t.kind === 'positional' && (terminator === -1 || i < terminator),
    );
    const serverArgv =
      terminator === -1
        ? []
        : tokens.slice(terminator + 1).flatMap((t) => (t.kind === 'positional' ? [t.value] : []));

    if (before.length > 1) {
      throw new ConfigError(
        `Unexpected argument ${JSON.stringify(before[1]?.value)}. Put the server command after "--", for example: mcpos-probe check -- node dist/index.js`,
      );
    }
    const commandArg = before[0]?.value ?? 'probe';
    if (!COMMANDS.includes(commandArg as Command)) {
      throw new ConfigError(
        `Unknown command ${JSON.stringify(commandArg)}. Use one of: ${COMMANDS.join(', ')}. Put the server command after "--".`,
      );
    }
    const command = commandArg as Command;

    const config = loadConfig(values.config, io.cwd);

    // Server: the command line wins over the config file.
    let server: ServerTarget | undefined = config.server;
    if (serverArgv.length > 0 && values.url) {
      throw new ConfigError('Give either a server command after "--" or --url, not both.');
    }
    if (serverArgv.length > 0) {
      const [cmd, ...args] = serverArgv as [string, ...string[]];
      server = { command: cmd, args, cwd: resolve(io.cwd, values.cwd ?? '.') };
    } else if (values.url) {
      server = { url: values.url };
    } else if (values.cwd && server && !isHttpTarget(server)) {
      server = { ...server, cwd: resolve(io.cwd, values.cwd) };
    }
    if (!server) {
      throw new ConfigError(
        'No server to probe. Add a "server" section to probe.yaml, or pass one: mcpos-probe -- node dist/index.js (stdio) or mcpos-probe --url http://localhost:3000/mcp (HTTP).',
      );
    }

    const headers = (values.header ?? []).map((h) => parseKeyValue(h, ':', '--header'));
    const envs = (values.env ?? []).map((e) => parseKeyValue(e, '=', '--env'));
    if (isHttpTarget(server)) {
      if (envs.length > 0) throw new ConfigError('--env only applies to a stdio server.');
      if (values.cwd) throw new ConfigError('--cwd only applies to a stdio server.');
      if (headers.length > 0)
        server = { ...server, headers: { ...server.headers, ...Object.fromEntries(headers) } };
      try {
        new URL(server.url);
      } catch {
        throw new ConfigError(`Not a valid URL: ${JSON.stringify(server.url)}`);
      }
    } else {
      if (headers.length > 0)
        throw new ConfigError('--header only applies to an HTTP server (--url).');
      if (envs.length > 0)
        server = { ...server, env: { ...server.env, ...Object.fromEntries(envs) } };
    }

    const timeouts: Partial<Timeouts> = { ...config.timeouts };
    if (values.timeout) {
      const value = parseMs(values.timeout);
      timeouts.connect = value;
      timeouts.list = value;
      timeouts.call = value;
    }
    const snapshot = values.snapshot ? resolve(io.cwd, values.snapshot) : config.snapshot;
    const base = { server, fixtures: config.fixtures, timeouts };

    let result: RunResult;
    if (command === 'check') {
      result = await check({ ...base, snapshot, strict: values.strict === true || config.strict });
    } else if (command === 'update') {
      result = await update({ ...base, snapshot, force: values.force === true });
    } else {
      result = await run(base);
    }

    if (values.junit) {
      const path = resolve(io.cwd, values.junit);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, renderJunit(result));
    }
    if (json) io.stdout(renderJson(result));
    else io.stdout(renderTerminal(result, { color: io.color && values['no-color'] !== true }));
    return result.exitCode;
  } catch (error) {
    const known =
      error instanceof ConfigError ||
      (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    const message = known
      ? errorMessage(error)
      : `Unexpected error: ${(error as Error)?.stack ?? errorMessage(error)}`;
    if (json) {
      io.stdout(
        `${JSON.stringify({ mcposProbe: VERSION, status: 'error', exitCode: ExitCode.ProbeError, error: message }, null, 2)}\n`,
      );
    } else {
      io.stderr(`mcpos-probe: ${message}\n`);
      if (known && !(error instanceof ConfigError))
        io.stderr('Run "mcpos-probe --help" for usage.\n');
    }
    return ExitCode.ProbeError;
  }
}

const code = await main(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
  color: shouldColor(),
});
process.exitCode = code;
// Do not let a server that ignores the close signal keep the process alive.
setTimeout(() => process.exit(code), 3_000).unref();
