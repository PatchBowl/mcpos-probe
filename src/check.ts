import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { DEFAULT_SNAPSHOT_FILE } from './config.js';
import { ConfigError, ExitCode } from './errors.js';
import { emptyReport, type ProbeOptions, probe } from './probe.js';
import {
  buildSnapshot,
  type Change,
  diffSnapshots,
  readSnapshot,
  type Snapshot,
  writeSnapshot,
} from './snapshot.js';
import type { ProbeReport } from './types.js';

export type Status = 'pass' | 'fail' | 'error';

export type Command = 'probe' | 'check' | 'update';

/** The outcome of a run, for reporters and exit codes. */
export interface RunResult {
  command: Command;
  status: Status;
  exitCode: ExitCode;
  report: ProbeReport;
  /** Snapshot file used by check or written by update. */
  snapshotPath?: string;
  /** Snapshot differences found by check. */
  changes: Change[];
  /** True when update wrote the snapshot file. */
  snapshotWritten?: boolean;
  /** A probe or config problem that stopped the run, for exit code 2. */
  error?: string;
  /** Short notes for people, such as how to accept a change. */
  notes: string[];
}

export interface CheckOptions extends ProbeOptions {
  /** Snapshot file. Defaults to mcpos-probe.snapshot.json in the working directory. */
  snapshot?: string;
  /** Treat warnings (new tools, changed descriptions or results) as failures. */
  strict?: boolean;
}

export interface UpdateOptions extends ProbeOptions {
  snapshot?: string;
  /** Write the snapshot even when a fixture fails. */
  force?: boolean;
}

function fixtureFailures(report: ProbeReport): number {
  return report.fixtures.filter((f) => !f.passed).length;
}

function probeError(report: ProbeReport): string {
  const failure = report.failure;
  return failure ? `${failure.step} failed: ${failure.message}` : 'the probe did not complete';
}

function finish(result: Omit<RunResult, 'status' | 'exitCode'>, failed: boolean): RunResult {
  if (result.error !== undefined)
    return { ...result, status: 'error', exitCode: ExitCode.ProbeError };
  if (failed) return { ...result, status: 'fail', exitCode: ExitCode.TestFailure };
  return { ...result, status: 'pass', exitCode: ExitCode.Pass };
}

/** Probes a server and runs its fixtures, with no snapshot. */
export async function run(options: ProbeOptions): Promise<RunResult> {
  const report = await probe(options);
  const base = { command: 'probe' as const, report, changes: [], notes: [] };
  if (!report.ok) return finish({ ...base, error: probeError(report) }, true);
  return finish(base, fixtureFailures(report) > 0);
}

/**
 * Probes a server, runs its fixtures and compares the result with the saved
 * snapshot. Fails on removed tools, changed schemas and failed expectations.
 * New tools and other changes are warnings unless `strict` is set.
 *
 * Never throws for server problems: check `status` and `exitCode`.
 * Throws a ConfigError only when the snapshot file cannot be read.
 */
export async function check(options: CheckOptions): Promise<RunResult> {
  const snapshotPath = resolve(options.snapshot ?? DEFAULT_SNAPSHOT_FILE);
  // Read the snapshot first so a bad file fails fast, before the server starts.
  let saved: Snapshot | undefined;
  try {
    saved = readSnapshot(snapshotPath);
  } catch (error) {
    if (error instanceof ConfigError) {
      return finish(
        {
          command: 'check',
          report: emptyReport(options.server),
          snapshotPath,
          changes: [],
          error: error.message,
          notes: [],
        },
        true,
      );
    }
    throw error;
  }

  if (!saved) {
    return finish(
      {
        command: 'check',
        report: emptyReport(options.server),
        snapshotPath,
        changes: [],
        error: `no snapshot at ${snapshotPath}`,
        notes: ['Run "mcpos-probe update" to create it, then commit the file.'],
      },
      true,
    );
  }

  const report = await probe(options);
  const base = { command: 'check' as const, report, snapshotPath, notes: [] as string[] };
  if (!report.ok) return finish({ ...base, changes: [], error: probeError(report) }, true);

  const changes = diffSnapshots(saved, buildSnapshot(report), { strict: options.strict ?? false });
  const errors = changes.filter((c) => c.severity === 'error').length;
  const warnings = changes.length - errors;
  if (changes.length > 0) {
    base.notes.push(
      'If these changes are intended, run "mcpos-probe update" and commit the snapshot.',
    );
  }
  if (warnings > 0 && !options.strict) {
    base.notes.push('Warnings do not fail the check. Pass --strict to fail on them too.');
  }
  return finish({ ...base, changes }, errors > 0 || fixtureFailures(report) > 0);
}

/**
 * Probes a server, runs its fixtures and writes a fresh snapshot.
 * Refuses to write when a fixture fails, unless `force` is set.
 */
export async function update(options: UpdateOptions): Promise<RunResult> {
  const snapshotPath = resolve(options.snapshot ?? DEFAULT_SNAPSHOT_FILE);
  const report = await probe(options);
  const base = {
    command: 'update' as const,
    report,
    snapshotPath,
    changes: [],
    notes: [] as string[],
  };
  if (!report.ok) return finish({ ...base, error: probeError(report) }, true);

  const failed = fixtureFailures(report);
  if (failed > 0 && !options.force) {
    base.notes.push(
      `Snapshot not written: ${failed} fixture${failed === 1 ? '' : 's'} failed. Fix them, or pass --force to write it anyway.`,
    );
    return finish({ ...base, snapshotWritten: false }, true);
  }
  const existed = existsSync(snapshotPath);
  writeSnapshot(snapshotPath, buildSnapshot(report));
  base.notes.push(`${existed ? 'Updated' : 'Created'} the snapshot. Commit it with your code.`);
  return finish({ ...base, snapshotWritten: true }, failed > 0);
}
