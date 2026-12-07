import { parsePattern } from './config.js';
import type { CallToolResult, Expectation } from './types.js';
import { isPlainObject } from './util.js';

/** Joins the text of every `text` content item with newlines. */
export function resultText(result: CallToolResult): string {
  return (result.content ?? [])
    .filter((item): item is { type: 'text'; text: string } => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
}

function preview(value: unknown, max = 120): string {
  const text =
    typeof value === 'string' ? JSON.stringify(value) : (JSON.stringify(value) ?? 'undefined');
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/**
 * Checks that `actual` contains `expected`, in the style of toMatchObject:
 * objects may have extra keys, arrays must have the same length and each
 * element must match, other values must be equal. Returns the first mismatch.
 */
export function findSubsetMismatch(
  expected: unknown,
  actual: unknown,
  path = '',
): string | undefined {
  const at = path === '' ? 'result' : `result${path}`;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${at}: expected an array, got ${preview(actual)}`;
    if (expected.length !== actual.length) {
      return `${at}: expected ${expected.length} items, got ${actual.length}`;
    }
    for (let i = 0; i < expected.length; i++) {
      const mismatch = findSubsetMismatch(expected[i], actual[i], `${path}[${i}]`);
      if (mismatch) return mismatch;
    }
    return undefined;
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return `${at}: expected an object, got ${preview(actual)}`;
    for (const [key, value] of Object.entries(expected)) {
      const childPath = /^[A-Za-z_$][\w$]*$/.test(key)
        ? `${path}.${key}`
        : `${path}[${JSON.stringify(key)}]`;
      if (!(key in actual)) return `result${childPath}: missing (expected ${preview(value)})`;
      const mismatch = findSubsetMismatch(value, actual[key], childPath);
      if (mismatch) return mismatch;
    }
    return undefined;
  }
  if (!Object.is(expected, actual)) {
    return `${at}: expected ${preview(expected)}, got ${preview(actual)}`;
  }
  return undefined;
}

/**
 * Checks a tool call outcome against a fixture's expectations.
 * Pass the result when the call returned, or the error message when it threw.
 * Returns one line per unmet expectation.
 */
export function evaluate(
  expectation: Expectation | undefined,
  outcome: { result: CallToolResult } | { error: string },
): string[] {
  const expect = expectation ?? {};
  const wantError = expect.isError ?? false;

  if ('error' in outcome) {
    return [`call failed: ${outcome.error}`];
  }

  const { result } = outcome;
  const failures: string[] = [];
  const isError = result.isError === true;
  const text = resultText(result);

  if (wantError && !isError) {
    failures.push(
      `expected isError: true, but the call succeeded${text ? `: ${preview(text)}` : ''}`,
    );
  } else if (!wantError && isError) {
    failures.push(
      `expected success, but the tool returned isError: true${text ? `: ${preview(text)}` : ''}`,
    );
  }

  if (expect.match !== undefined) {
    const mismatch = findSubsetMismatch(expect.match, result);
    if (mismatch) failures.push(`match: ${mismatch}`);
  }

  for (const needle of expect.contains ?? []) {
    if (!text.includes(needle)) {
      failures.push(`expected text to contain ${preview(needle)}, got ${preview(text)}`);
    }
  }

  for (const pattern of expect.matches ?? []) {
    if (!parsePattern(pattern).test(text)) {
      failures.push(`expected text to match ${pattern}, got ${preview(text)}`);
    }
  }

  return failures;
}
