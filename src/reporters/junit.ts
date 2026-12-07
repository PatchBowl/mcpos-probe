import type { RunResult } from '../check.js';

interface TestCase {
  name: string;
  classname: string;
  timeMs: number;
  failure?: { message: string; body: string };
  error?: { message: string; body: string };
  skipped?: string;
  systemOut?: string;
}

interface Suite {
  name: string;
  cases: TestCase[];
}

// XML 1.0 allows tab, newline, carriage return and most printable characters.
// Anything else (such as raw control bytes from a server) is dropped.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const INVALID_XML = /[^\u0009\u000a\u000d -퟿-�]/gu;

export function escapeXml(text: string): string {
  return text
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const seconds = (ms: number) => (ms / 1000).toFixed(3);

function buildSuites(result: RunResult): Suite[] {
  const { report } = result;
  const suites: Suite[] = [];

  const probeCases: TestCase[] = report.steps.map((step) => {
    const c: TestCase = { name: step.name, classname: 'probe', timeMs: step.durationMs };
    if (step.status === 'failed') {
      const body = [
        step.message ?? '',
        ...(report.stderr.length > 0 ? ['', 'Server stderr:', ...report.stderr] : []),
      ].join('\n');
      c.error = { message: step.message ?? 'failed', body };
    } else if (step.status === 'skipped') {
      c.skipped = step.message ?? 'skipped';
    } else if (step.count !== undefined) {
      c.systemOut = `${step.count} listed`;
    }
    return c;
  });
  if (probeCases.length === 0 && result.error !== undefined) {
    probeCases.push({
      name: 'setup',
      classname: 'probe',
      timeMs: 0,
      error: { message: result.error, body: result.error },
    });
  }
  suites.push({ name: 'probe', cases: probeCases });

  if (report.fixtures.length > 0) {
    suites.push({
      name: 'fixtures',
      cases: report.fixtures.map((f) => {
        const c: TestCase = { name: f.name, classname: `fixtures.${f.tool}`, timeMs: f.durationMs };
        if (!f.passed)
          c.failure = { message: f.failures[0] ?? 'failed', body: f.failures.join('\n') };
        return c;
      }),
    });
  }

  if (result.command === 'check' && result.error === undefined) {
    const bySubject = new Map<string, RunResult['changes']>();
    for (const tool of report.tools) bySubject.set(`tool ${tool.name}`, []);
    for (const change of result.changes) {
      const key = change.kind.startsWith('fixture')
        ? `fixture ${change.subject}`
        : `tool ${change.subject}`;
      bySubject.set(key, [...(bySubject.get(key) ?? []), change]);
    }
    const cases: TestCase[] = [...bySubject.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([name, changes]) => {
        const c: TestCase = { name, classname: 'snapshot', timeMs: 0 };
        const lines = changes.flatMap((ch) => [
          `${ch.severity}: ${ch.message}`,
          ...ch.details.map((d) => `  ${d}`),
        ]);
        const errors = changes.filter((ch) => ch.severity === 'error');
        if (errors.length > 0) {
          c.failure = { message: errors.map((e) => e.message).join('; '), body: lines.join('\n') };
        } else if (lines.length > 0) {
          c.systemOut = lines.join('\n');
        }
        return c;
      });
    suites.push({ name: 'snapshot', cases });
  }
  return suites;
}

/** Renders a run as JUnit XML, which most CI systems can show as test results. */
export function renderJunit(result: RunResult): string {
  const suites = buildSuites(result);
  const count = (pick: (c: TestCase) => unknown) =>
    suites.reduce((n, s) => n + s.cases.filter(pick).length, 0);
  const total = suites.reduce((n, s) => n + s.cases.length, 0);
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  out.push(
    `<testsuites name="mcpos-probe" tests="${total}" failures="${count((c) => c.failure)}" errors="${count((c) => c.error)}" skipped="${count((c) => c.skipped)}" time="${seconds(result.report.durationMs)}">`,
  );
  for (const suite of suites) {
    const time = suite.cases.reduce((n, c) => n + c.timeMs, 0);
    out.push(
      `  <testsuite name="${escapeXml(suite.name)}" tests="${suite.cases.length}" failures="${suite.cases.filter((c) => c.failure).length}" errors="${suite.cases.filter((c) => c.error).length}" skipped="${suite.cases.filter((c) => c.skipped).length}" time="${seconds(time)}">`,
    );
    for (const c of suite.cases) {
      const open = `    <testcase name="${escapeXml(c.name)}" classname="${escapeXml(c.classname)}" time="${seconds(c.timeMs)}"`;
      const inner: string[] = [];
      if (c.failure) {
        inner.push(
          `      <failure message="${escapeXml(c.failure.message)}">${escapeXml(c.failure.body)}</failure>`,
        );
      }
      if (c.error) {
        inner.push(
          `      <error message="${escapeXml(c.error.message)}">${escapeXml(c.error.body)}</error>`,
        );
      }
      if (c.skipped !== undefined) inner.push(`      <skipped message="${escapeXml(c.skipped)}"/>`);
      if (c.systemOut) inner.push(`      <system-out>${escapeXml(c.systemOut)}</system-out>`);
      if (inner.length === 0) out.push(`${open}/>`);
      else out.push(`${open}>`, ...inner, '    </testcase>');
    }
    out.push('  </testsuite>');
  }
  out.push('</testsuites>');
  return `${out.join('\n')}\n`;
}
