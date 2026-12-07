import { describe, expect, it } from 'vitest';

import { evaluate, findSubsetMismatch, resultText } from '../src/expectations.js';
import type { CallToolResult } from '../src/types.js';

const ok: CallToolResult = {
  content: [
    { type: 'text', text: 'Hello, Ada.' },
    { type: 'text', text: 'Second line' },
  ],
  structuredContent: { greeting: 'Hello', tags: ['a', 'b'], nested: { count: 2 } },
};

const toolError: CallToolResult = { content: [{ type: 'text', text: 'bad input' }], isError: true };

describe('resultText', () => {
  it('joins text content', () => {
    expect(resultText(ok)).toBe('Hello, Ada.\nSecond line');
  });
});

describe('findSubsetMismatch', () => {
  it('accepts a subset of keys', () => {
    expect(findSubsetMismatch({ structuredContent: { nested: { count: 2 } } }, ok)).toBeUndefined();
  });

  it('reports the first mismatch with a path', () => {
    expect(findSubsetMismatch({ structuredContent: { nested: { count: 3 } } }, ok)).toBe(
      'result.structuredContent.nested.count: expected 3, got 2',
    );
    expect(findSubsetMismatch({ structuredContent: { missing: 1 } }, ok)).toBe(
      'result.structuredContent.missing: missing (expected 1)',
    );
  });

  it('requires arrays to have the same length', () => {
    expect(findSubsetMismatch({ structuredContent: { tags: ['a'] } }, ok)).toBe(
      'result.structuredContent.tags: expected 1 items, got 2',
    );
    expect(
      findSubsetMismatch({ content: [{ type: 'text' }, { text: 'Second line' }] }, ok),
    ).toBeUndefined();
  });
});

describe('evaluate', () => {
  it('passes a successful call by default', () => {
    expect(evaluate(undefined, { result: ok })).toEqual([]);
  });

  it('fails a tool error unless isError is expected', () => {
    expect(evaluate(undefined, { result: toolError })[0]).toMatch(
      /expected success, but the tool returned isError: true/,
    );
    expect(evaluate({ isError: true }, { result: toolError })).toEqual([]);
    expect(evaluate({ isError: true }, { result: ok })[0]).toMatch(/expected isError: true/);
  });

  it('fails when the call threw', () => {
    expect(evaluate({ isError: true }, { error: 'Connection closed' })).toEqual([
      'call failed: Connection closed',
    ]);
  });

  it('checks contains and matches against the text', () => {
    expect(
      evaluate(
        { contains: ['Ada', 'Second'], matches: ['^Hello', '/second LINE$/i'] },
        { result: ok },
      ),
    ).toEqual([]);
    const failures = evaluate({ contains: ['Grace'], matches: ['^Bye'] }, { result: ok });
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/expected text to contain "Grace"/);
    expect(failures[1]).toMatch(/expected text to match \^Bye/);
  });

  it('checks a JSON subset match', () => {
    expect(
      evaluate({ match: { structuredContent: { greeting: 'Hello' } } }, { result: ok }),
    ).toEqual([]);
    expect(evaluate({ match: { structuredContent: { greeting: 'Hi' } } }, { result: ok })).toEqual([
      'match: result.structuredContent.greeting: expected "Hi", got "Hello"',
    ]);
  });
});
