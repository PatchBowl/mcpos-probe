import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { errorMessage } from './errors.js';
import { evaluate } from './expectations.js';
import {
  type CallToolResult,
  DEFAULT_TIMEOUTS,
  type Fixture,
  type FixtureResult,
  isHttpTarget,
  type ProbeReport,
  type ServerTarget,
  type StepName,
  type StepResult,
  type Timeouts,
} from './types.js';
import { round, TailBuffer, withTimeout } from './util.js';

const pkg = createRequire(import.meta.url)('../package.json') as { version: string };

/** The version of this package. */
export const VERSION: string = pkg.version;

export interface ProbeOptions {
  server: ServerTarget;
  fixtures?: Fixture[];
  timeouts?: Partial<Timeouts>;
}

type Transport = StdioClientTransport | StreamableHTTPClientTransport;

/** The command line or URL for a target, without env values or headers. */
export function describeTarget(target: ServerTarget): string {
  if (isHttpTarget(target)) return target.url;
  const quote = (part: string) => (/[\s"']/.test(part) ? JSON.stringify(part) : part);
  return [target.command, ...(target.args ?? [])].map(quote).join(' ');
}

function inheritedEnv(extra: Record<string, string> | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

function createTransport(target: ServerTarget, stderr: TailBuffer): Transport {
  if (isHttpTarget(target)) {
    return new StreamableHTTPClientTransport(new URL(target.url), {
      requestInit: { headers: target.headers ?? {} },
    });
  }
  const params: ConstructorParameters<typeof StdioClientTransport>[0] = {
    command: target.command,
    args: target.args ?? [],
    env: inheritedEnv(target.env),
    stderr: 'pipe',
  };
  if (target.cwd) params.cwd = target.cwd;
  const transport = new StdioClientTransport(params);
  transport.stderr?.on('data', (chunk: Buffer | string) => stderr.push(chunk.toString()));
  return transport;
}

/** A report for a probe that has not run yet. */
export function emptyReport(server: ServerTarget): ProbeReport {
  return {
    ok: false,
    transport: isHttpTarget(server) ? 'http' : 'stdio',
    target: describeTarget(server),
    steps: [],
    tools: [],
    resources: [],
    prompts: [],
    fixtures: [],
    stderr: [],
    durationMs: 0,
  };
}

/**
 * Connects to an MCP server, runs `initialize`, lists its tools (and resources
 * and prompts when it advertises them), then runs each fixture.
 *
 * It does not throw when the server misbehaves: a server that will not start,
 * fails a step or times out comes back as a report with `ok: false` and a
 * `failure`. Fixture outcomes are in `report.fixtures`.
 */
export async function probe(options: ProbeOptions): Promise<ProbeReport> {
  const timeouts: Timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  const started = performance.now();
  const stderr = new TailBuffer();
  const report = emptyReport(options.server);

  const client = new Client({ name: 'mcpos-probe', version: VERSION });
  // Protocol errors are surfaced through the rejected requests; keep the
  // client from printing them a second time.
  client.onerror = () => {};
  let closedEarly = false;

  const runStep = async <T>(
    name: StepName,
    ms: number,
    fn: (signal: AbortSignal) => Promise<T>,
    count?: (value: T) => number,
  ): Promise<T | undefined> => {
    const stepStart = performance.now();
    try {
      const value = await withTimeout(name, ms, fn);
      const step: StepResult = {
        name,
        status: 'ok',
        durationMs: round(performance.now() - stepStart),
      };
      if (count) step.count = count(value);
      report.steps.push(step);
      return value;
    } catch (error) {
      const message = closedMessage(errorMessage(error), closedEarly, report.transport);
      report.steps.push({
        name,
        status: 'failed',
        durationMs: round(performance.now() - stepStart),
        message,
      });
      report.failure = { step: name, message };
      return undefined;
    }
  };

  const skip = (name: StepName, message: string) => {
    report.steps.push({ name, status: 'skipped', durationMs: 0, message });
  };

  let transport: Transport | undefined;
  try {
    transport = createTransport(options.server, stderr);
    transport.onclose = () => {
      closedEarly = true;
    };
    const connected = await runStep('initialize', timeouts.connect, async (signal) => {
      await client.connect(transport as Transport, { timeout: timeouts.connect, signal });
      return true;
    });
    if (!connected) return report;
    // connect() replaces onclose with the client's own handler; chain ours back on.
    const clientOnClose = transport.onclose;
    transport.onclose = () => {
      closedEarly = true;
      clientOnClose?.();
    };

    const protocolVersion = client.getNegotiatedProtocolVersion();
    const serverInfo = client.getServerVersion();
    const capabilities = client.getServerCapabilities();
    const instructions = client.getInstructions();
    if (protocolVersion) report.protocolVersion = protocolVersion;
    if (serverInfo) report.serverInfo = serverInfo;
    if (capabilities) report.capabilities = capabilities;
    if (instructions) report.instructions = instructions;

    const tools = await runStep(
      'tools/list',
      timeouts.list,
      (signal) => client.listTools(undefined, { timeout: timeouts.list, signal }),
      (r) => r.tools.length,
    );
    if (!tools) return report;
    report.tools = tools.tools;

    if (capabilities?.resources) {
      const resources = await runStep(
        'resources/list',
        timeouts.list,
        (signal) => client.listResources(undefined, { timeout: timeouts.list, signal }),
        (r) => r.resources.length,
      );
      if (!resources) return report;
      report.resources = resources.resources;
    } else {
      skip('resources/list', 'the server does not advertise resources');
    }

    if (capabilities?.prompts) {
      const prompts = await runStep(
        'prompts/list',
        timeouts.list,
        (signal) => client.listPrompts(undefined, { timeout: timeouts.list, signal }),
        (r) => r.prompts.length,
      );
      if (!prompts) return report;
      report.prompts = prompts.prompts;
    } else {
      skip('prompts/list', 'the server does not advertise prompts');
    }

    report.ok = true;

    const toolNames = new Set(report.tools.map((t) => t.name));
    for (const fixture of options.fixtures ?? []) {
      report.fixtures.push(
        await runFixture(client, fixture, toolNames, timeouts, () => closedEarly, report.transport),
      );
    }
    return report;
  } catch (error) {
    // Only reached for failures outside a step, such as a transport that
    // cannot be built. Record it against initialize.
    const message = errorMessage(error);
    if (!report.failure) {
      report.steps.push({ name: 'initialize', status: 'failed', durationMs: 0, message });
      report.failure = { step: 'initialize', message };
    }
    return report;
  } finally {
    try {
      await withTimeout('close', 5_000, () => client.close());
    } catch {
      // The server may already be gone.
    }
    report.stderr = stderr.lines();
    report.durationMs = round(performance.now() - started);
  }
}

/** Adds a hint when a request failed because the connection went away. */
function closedMessage(
  message: string,
  closed: boolean,
  transport: ProbeReport['transport'],
): string {
  // Over HTTP the client closes the transport itself after a failed request,
  // so a close says nothing about the server.
  if (!closed || transport !== 'stdio') return message;
  const hint = 'the server process exited';
  return message.includes(hint) ? message : `${message} (${hint})`;
}

async function runFixture(
  client: Client,
  fixture: Fixture,
  toolNames: Set<string>,
  timeouts: Timeouts,
  isClosed: () => boolean,
  transport: ProbeReport['transport'],
): Promise<FixtureResult> {
  const snapshot = fixture.snapshot ?? true;
  const base = { name: fixture.name, tool: fixture.tool, snapshot };
  if (!toolNames.has(fixture.tool)) {
    return {
      ...base,
      passed: false,
      durationMs: 0,
      failures: [`tool "${fixture.tool}" is not in tools/list`],
    };
  }
  if (isClosed()) {
    const error =
      transport === 'stdio'
        ? 'the server process exited before this call'
        : 'the server closed the connection before this call';
    return { ...base, passed: false, durationMs: 0, failures: [`call failed: ${error}`], error };
  }

  const ms = fixture.timeout ?? timeouts.call;
  const start = performance.now();
  let outcome: { result: CallToolResult } | { error: string };
  try {
    const result = await withTimeout(`tools/call ${fixture.tool}`, ms, (signal) =>
      client.callTool(
        { name: fixture.tool, arguments: fixture.arguments ?? {} },
        { timeout: ms, signal },
      ),
    );
    outcome = { result: result as CallToolResult };
  } catch (error) {
    outcome = { error: closedMessage(errorMessage(error), isClosed(), transport) };
  }
  const durationMs = round(performance.now() - start);
  const failures = evaluate(fixture.expect, outcome);
  const result: FixtureResult = { ...base, passed: failures.length === 0, durationMs, failures };
  if ('result' in outcome) result.result = outcome.result;
  else result.error = outcome.error;
  return result;
}
