/** Exit codes used by the CLI and returned on every result. */
export const ExitCode = {
  /** Everything passed. */
  Pass: 0,
  /** The server was reached, but a fixture or the snapshot check failed. */
  TestFailure: 1,
  /** The probe could not run: bad config, the server would not start, a step timed out. */
  ProbeError: 2,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** A problem with probe.yaml, a snapshot file or the options passed in. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  /** One line per problem, already formatted for people. */
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(issues.length > 0 ? `${message}\n${issues.map((i) => `  - ${i}`).join('\n')}` : message);
    this.issues = issues;
  }
}

/** A step that took longer than its timeout. */
export class TimeoutError extends Error {
  override readonly name = 'TimeoutError';

  constructor(step: string, ms: number) {
    super(`${step} timed out after ${ms} ms`);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
