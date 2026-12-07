import type {
  CallToolResult,
  Implementation,
  Prompt,
  Resource,
  ServerCapabilities,
  Tool,
} from '@modelcontextprotocol/client';

export type { CallToolResult, Implementation, Prompt, Resource, ServerCapabilities, Tool };

/** Start a local server as a child process and talk to it over stdio. */
export interface StdioTarget {
  command: string;
  args?: string[];
  /** Extra environment variables. The child also inherits the parent's environment. */
  env?: Record<string, string>;
  /** Working directory for the child process. */
  cwd?: string;
}

/** Connect to a running server over streamable HTTP. */
export interface HttpTarget {
  url: string;
  headers?: Record<string, string>;
}

export type ServerTarget = StdioTarget | HttpTarget;

export function isHttpTarget(target: ServerTarget): target is HttpTarget {
  return 'url' in target;
}

/** Per-step timeouts in milliseconds. */
export interface Timeouts {
  /** Starting the server plus the `initialize` handshake. */
  connect: number;
  /** Each of `tools/list`, `resources/list` and `prompts/list`. */
  list: number;
  /** Each fixture tool call, unless the fixture sets its own. */
  call: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = {
  connect: 30_000,
  list: 10_000,
  call: 30_000,
};

/** What a fixture expects back from its tool call. */
export interface Expectation {
  /**
   * `false` (the default): the call must succeed and the result must not set `isError`.
   * `true`: the result must set `isError: true`.
   */
  isError?: boolean;
  /** A JSON subset the full CallToolResult must match. */
  match?: unknown;
  /** Each string must appear in the joined text content. */
  contains?: string[];
  /** Each pattern must match the joined text content. Use `/pattern/flags` for flags. */
  matches?: string[];
}

export interface Fixture {
  name: string;
  tool: string;
  arguments?: Record<string, unknown>;
  expect?: Expectation;
  /** Timeout for this call in milliseconds. */
  timeout?: number;
  /** Set to false to leave this result out of the snapshot (for output that changes every run). */
  snapshot?: boolean;
}

export type StepName = 'initialize' | 'tools/list' | 'resources/list' | 'prompts/list';

export interface StepResult {
  name: StepName;
  status: 'ok' | 'failed' | 'skipped';
  durationMs: number;
  /** Why the step failed or was skipped. */
  message?: string;
  /** Number of items listed, for the list steps. */
  count?: number;
}

export interface FixtureResult {
  name: string;
  tool: string;
  passed: boolean;
  durationMs: number;
  /** One line per unmet expectation. Empty when the fixture passed. */
  failures: string[];
  /** The tool result, when the call returned one. */
  result?: CallToolResult;
  /** The protocol or transport error, when the call threw. */
  error?: string;
  snapshot: boolean;
}

/** Why a probe could not complete. */
export interface ProbeFailure {
  step: StepName;
  message: string;
}

export interface ProbeReport {
  /** True when every probe step ran. Fixtures can still fail. */
  ok: boolean;
  transport: 'stdio' | 'http';
  /** The command line or URL probed. Never includes env values or headers. */
  target: string;
  protocolVersion?: string;
  serverInfo?: Implementation;
  capabilities?: ServerCapabilities;
  instructions?: string;
  steps: StepResult[];
  tools: Tool[];
  resources: Resource[];
  prompts: Prompt[];
  fixtures: FixtureResult[];
  failure?: ProbeFailure;
  /** The last lines the server wrote to stderr (stdio only). */
  stderr: string[];
  durationMs: number;
}
