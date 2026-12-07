// Library entry point. mcpOS uses these to power `mcpos test`.

export {
  type CheckOptions,
  type Command,
  check,
  type RunResult,
  run,
  type Status,
  type UpdateOptions,
  update,
} from './check.js';
export {
  CONFIG_FILE_NAMES,
  DEFAULT_SNAPSHOT_FILE,
  findConfigFile,
  interpolate,
  loadConfig,
  loadConfigFile,
  type ProbeConfig,
  parseConfig,
} from './config.js';
export { ConfigError, ExitCode, TimeoutError } from './errors.js';
export { evaluate, findSubsetMismatch, resultText } from './expectations.js';
export { describeTarget, type ProbeOptions, probe, VERSION } from './probe.js';
export { renderJson } from './reporters/json.js';
export { renderJunit } from './reporters/junit.js';
export { renderTerminal, shouldColor, type TerminalOptions } from './reporters/terminal.js';
export {
  buildSnapshot,
  type Change,
  type ChangeKind,
  diffSnapshots,
  readSnapshot,
  SNAPSHOT_FORMAT,
  type Snapshot,
  type SnapshotFixture,
  type SnapshotTool,
  serializeSnapshot,
  writeSnapshot,
} from './snapshot.js';
export {
  type CallToolResult,
  DEFAULT_TIMEOUTS,
  type Expectation,
  type Fixture,
  type FixtureResult,
  type HttpTarget,
  type Implementation,
  isHttpTarget,
  type ProbeFailure,
  type ProbeReport,
  type Prompt,
  type Resource,
  type ServerCapabilities,
  type ServerTarget,
  type StdioTarget,
  type StepName,
  type StepResult,
  type Timeouts,
  type Tool,
} from './types.js';
