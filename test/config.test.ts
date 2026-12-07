import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  findConfigFile,
  interpolate,
  loadConfig,
  parseConfig,
  parsePattern,
} from '../src/config.js';
import { ConfigError } from '../src/errors.js';
import { tempDir } from './helpers.js';

const dir = resolve('/project');

function issuesOf(input: unknown, env: NodeJS.ProcessEnv = {}): string[] {
  try {
    parseConfig(input, { dir, env });
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
}

describe('parseConfig', () => {
  it('reads a stdio server, fixtures and defaults', () => {
    const config = parseConfig(
      {
        server: { command: 'node', args: ['dist/index.js', 3], env: { PORT: 8080 } },
        fixtures: [
          { tool: 'greet', arguments: { name: 'Ada' }, expect: { contains: 'Ada' } },
          { name: 'regex', tool: 'greet', expect: { matches: ['^Hello', '/ada/i'] } },
        ],
      },
      { dir },
    );
    expect(config.server).toEqual({
      command: 'node',
      args: ['dist/index.js', '3'],
      env: { PORT: '8080' },
      cwd: dir,
    });
    expect(config.snapshot).toBe(join(dir, 'mcpos-probe.snapshot.json'));
    expect(config.strict).toBe(false);
    expect(config.fixtures[0]).toEqual({
      name: 'greet',
      tool: 'greet',
      arguments: { name: 'Ada' },
      expect: { contains: ['Ada'] },
    });
    expect(config.fixtures[1]?.expect?.matches).toEqual(['^Hello', '/ada/i']);
  });

  it('reads an HTTP server with headers', () => {
    const config = parseConfig(
      { server: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } },
      { dir, env: { TOKEN: 'abc' } },
    );
    expect(config.server).toEqual({
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer abc' },
    });
  });

  it('suggests the right key for a typo', () => {
    expect(issuesOf({ fixtures: [{ tool: 'greet', argument: {} }] })).toEqual([
      'fixtures[0]: unknown key "argument" (did you mean "arguments"?)',
    ]);
    expect(issuesOf({ fixtures: [{ tool: 'greet', expect: { contain: 'x' } }] })).toEqual([
      'fixtures[0].expect: unknown key "contain" (did you mean "contains"?)',
    ]);
    expect(issuesOf({ sever: { command: 'node' } })[0]).toBe(
      '(top level): unknown key "sever" (did you mean "server"?)',
    );
  });

  it('reports missing and wrongly typed fields with their path', () => {
    expect(issuesOf({ fixtures: [{ arguments: {} }] })).toEqual(['fixtures[0].tool: is required']);
    const issues = issuesOf({ timeouts: { call: -5 } });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^timeouts\.call: /);
  });

  it('rejects an invalid regular expression', () => {
    const issues = issuesOf({ fixtures: [{ tool: 't', expect: { matches: '([a-z' } }] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(
      /^fixtures\[0\]\.expect\.matches: invalid regular expression "\(\[a-z"/,
    );
  });

  it('needs exactly one of command and url', () => {
    expect(issuesOf({ server: {} })).toEqual(['server: set "command" (stdio) or "url" (HTTP)']);
    expect(issuesOf({ server: { command: 'node', url: 'http://x' } })).toEqual([
      'server: set either "command" (stdio) or "url" (HTTP), not both',
    ]);
    expect(issuesOf({ server: { url: 'http://x', env: { A: '1' } } })).toEqual([
      'server.env: "env" only applies to a stdio server (one with "command")',
    ]);
    expect(issuesOf({ server: { url: 'ftp://x' } })[0]).toMatch(/must start with http/);
  });

  it('requires unique fixture names', () => {
    expect(issuesOf({ fixtures: [{ tool: 'a' }, { tool: 'a' }] })).toEqual([
      'fixtures[1]: name "a" is already used by fixtures[0]; give each fixture a unique "name"',
    ]);
  });

  it('reports unset environment variables', () => {
    expect(issuesOf({ server: { command: 'node', env: { KEY: '${API_KEY}' } } })).toEqual([
      'server.env.KEY: environment variable API_KEY is not set (use ${API_KEY:-default} for a fallback)',
    ]);
  });
});

describe('interpolate', () => {
  it('substitutes variables and defaults', () => {
    const missing: string[] = [];
    const env = { A: 'one', EMPTY: '' };
    expect(interpolate('${A}-${B:-two}-${EMPTY:-three}', env, (n) => missing.push(n))).toBe(
      'one-two-three',
    );
    expect(interpolate('${NOPE}', env, (n) => missing.push(n))).toBe('');
    expect(missing).toEqual(['NOPE']);
  });
});

describe('parsePattern', () => {
  it('supports plain and slash-delimited patterns', () => {
    expect(parsePattern('^a.c$').test('abc')).toBe(true);
    expect(parsePattern('/ABC/i').test('abc')).toBe(true);
    expect(parsePattern('/a/b/').source).toBe('a\\/b');
  });
});

describe('loadConfig', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it('prefers probe.yaml over mcpos-probe.yaml', () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeFileSync(join(tmp.dir, 'mcpos-probe.yaml'), 'strict: false\n');
    expect(findConfigFile(tmp.dir)).toBe('mcpos-probe.yaml');
    writeFileSync(join(tmp.dir, 'probe.yaml'), 'strict: true\nsnapshot: snaps/out.json\n');
    expect(findConfigFile(tmp.dir)).toBe('probe.yaml');
    const config = loadConfig(undefined, tmp.dir);
    expect(config.strict).toBe(true);
    expect(config.snapshot).toBe(join(tmp.dir, 'snaps', 'out.json'));
  });

  it('returns an empty config when there is no file', () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const config = loadConfig(undefined, tmp.dir);
    expect(config.server).toBeUndefined();
    expect(config.fixtures).toEqual([]);
  });

  it('gives a clear error for invalid YAML and a missing file', () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    writeFileSync(join(tmp.dir, 'probe.yaml'), 'fixtures:\n  - tool: [unclosed\n');
    expect(() => loadConfig(undefined, tmp.dir)).toThrow(/probe\.yaml is not valid YAML/);
    expect(() => loadConfig('nope.yaml', tmp.dir)).toThrow('Config file not found: nope.yaml');
  });
});
