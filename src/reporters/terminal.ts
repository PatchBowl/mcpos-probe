import { isAbsolute, relative } from 'node:path';

import type { RunResult } from '../check.js';
import { VERSION } from '../probe.js';

export interface TerminalOptions {
  color?: boolean;
  /** Paths under this directory are shown relative to it. Defaults to process.cwd(). */
  cwd?: string;
}

function displayPath(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? path : rel;
}

/** Whether to colour output, following NO_COLOR and FORCE_COLOR. */
export function shouldColor(stream: NodeJS.WriteStream = process.stdout): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return stream.isTTY === true;
}

function painter(enabled: boolean) {
  const wrap = (code: number, reset: number) => (text: string) =>
    enabled ? `\u001b[${code}m${text}\u001b[${reset}m` : text;
  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    cyan: wrap(36, 39),
  };
}

function ms(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Renders a run as readable text for a terminal or CI log. */
export function renderTerminal(result: RunResult, options: TerminalOptions = {}): string {
  const c = painter(options.color ?? false);
  const ok = c.green('✓');
  const bad = c.red('✗');
  const warn = c.yellow('!');
  const skip = c.dim('-');
  const lines: string[] = [];
  const { report } = result;

  lines.push(`${c.bold('mcpOS Probe')} ${c.dim(VERSION)}`);
  lines.push(`${c.dim('Target')}   ${report.target} ${c.dim(`(${report.transport})`)}`);
  if (report.serverInfo) {
    const info = report.serverInfo;
    const name = info.title ? `${info.title} (${info.name})` : info.name;
    lines.push(`${c.dim('Server')}   ${name} ${info.version}`);
  }
  if (report.protocolVersion) lines.push(`${c.dim('Protocol')} ${report.protocolVersion}`);

  if (report.steps.length > 0) {
    lines.push('');
    lines.push(c.bold('Probe'));
    const width = Math.max(...report.steps.map((s) => s.name.length));
    for (const step of report.steps) {
      const name = step.name.padEnd(width);
      if (step.status === 'ok') {
        const count = step.count !== undefined ? `  ${step.count}` : '';
        lines.push(`  ${ok} ${name}  ${c.dim(ms(step.durationMs))}${count}`);
      } else if (step.status === 'skipped') {
        lines.push(`  ${skip} ${c.dim(`${name}  skipped: ${step.message ?? ''}`)}`);
      } else {
        lines.push(`  ${bad} ${name}  ${c.red(step.message ?? 'failed')}`);
      }
    }
  }

  if (report.tools.length > 0) {
    lines.push('');
    lines.push(c.bold(`Tools (${report.tools.length})`));
    lines.push(
      `  ${report.tools
        .map((t) => t.name)
        .sort()
        .join(', ')}`,
    );
  }

  if (report.fixtures.length > 0) {
    lines.push('');
    lines.push(c.bold('Fixtures'));
    for (const f of report.fixtures) {
      const label = f.name === f.tool ? f.name : `${f.name} ${c.dim(`(${f.tool})`)}`;
      lines.push(`  ${f.passed ? ok : bad} ${label}  ${c.dim(ms(f.durationMs))}`);
      for (const failure of f.failures) lines.push(`      ${c.red(failure)}`);
    }
  }

  if (result.command === 'check' && result.snapshotPath && result.error === undefined) {
    lines.push('');
    lines.push(
      `${c.bold('Snapshot')} ${c.dim(displayPath(result.snapshotPath, options.cwd ?? process.cwd()))}`,
    );
    if (result.changes.length === 0) lines.push(`  ${ok} no changes`);
    for (const change of result.changes) {
      const mark = change.severity === 'error' ? bad : warn;
      const paint = change.severity === 'error' ? c.red : c.yellow;
      lines.push(`  ${mark} ${paint(change.message)}`);
      for (const detail of change.details) lines.push(`      ${c.dim(detail)}`);
    }
  }

  if (result.command === 'update' && result.snapshotPath && result.error === undefined) {
    lines.push('');
    lines.push(
      `${c.bold('Snapshot')} ${c.dim(displayPath(result.snapshotPath, options.cwd ?? process.cwd()))}`,
    );
    lines.push(result.snapshotWritten ? `  ${ok} written` : `  ${bad} ${c.red('not written')}`);
  }

  if (result.error !== undefined) {
    lines.push('');
    lines.push(`${bad} ${c.red(result.error)}`);
  }
  if (
    report.stderr.length > 0 &&
    (result.error !== undefined || report.fixtures.some((f) => !f.passed))
  ) {
    lines.push('');
    lines.push(c.dim('Server stderr (last lines):'));
    for (const line of report.stderr.slice(-15)) lines.push(c.dim(`  | ${line}`));
  }

  if (result.notes.length > 0) {
    lines.push('');
    for (const note of result.notes) lines.push(c.dim(note));
  }

  lines.push('');
  lines.push(summary(result, c));
  return `${lines.join('\n')}\n`;
}

function summary(result: RunResult, c: ReturnType<typeof painter>): string {
  const parts: string[] = [];
  const failed = result.report.fixtures.filter((f) => !f.passed).length;
  const passed = result.report.fixtures.length - failed;
  if (result.report.fixtures.length > 0) {
    parts.push(`${passed}/${result.report.fixtures.length} fixtures passed`);
  }
  const errors = result.changes.filter((ch) => ch.severity === 'error').length;
  const warnings = result.changes.length - errors;
  if (errors > 0) parts.push(plural(errors, 'snapshot error'));
  if (warnings > 0) parts.push(plural(warnings, 'warning'));
  if (result.snapshotWritten) parts.push('snapshot written');
  parts.push(ms(result.report.durationMs));
  const label =
    result.status === 'pass'
      ? c.green(c.bold('PASS'))
      : result.status === 'fail'
        ? c.red(c.bold('FAIL'))
        : c.red(c.bold('ERROR'));
  return `${label} ${c.dim(parts.join(', '))}`;
}
