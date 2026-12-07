import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';

import { ConfigError } from './errors.js';
import type { Fixture, ServerTarget, Timeouts } from './types.js';

/** Files looked for in the working directory when no --config is given, in order. */
export const CONFIG_FILE_NAMES = ['probe.yaml', 'mcpos-probe.yaml'] as const;

export const DEFAULT_SNAPSHOT_FILE = 'mcpos-probe.snapshot.json';

/** A loaded and validated probe.yaml. Paths are absolute. */
export interface ProbeConfig {
  /** The file this came from, if any. */
  path?: string;
  /** The directory relative paths resolve against. */
  dir: string;
  server?: ServerTarget;
  snapshot: string;
  strict: boolean;
  timeouts: Partial<Timeouts>;
  fixtures: Fixture[];
}

const scalar = z.union([z.string(), z.number(), z.boolean()]).transform((value) => String(value));

const positiveMs = z.number().int().positive().max(3_600_000);

const stringList = z
  .union([z.string(), z.array(z.string()).min(1)])
  .transform((value) => (Array.isArray(value) ? value : [value]));

/**
 * Parses `pattern` or `/pattern/flags` into a RegExp.
 * Throws a SyntaxError for an invalid pattern.
 */
export function parsePattern(source: string): RegExp {
  const slashed = /^\/(.*)\/([dgimsuvy]*)$/s.exec(source);
  if (slashed) return new RegExp(slashed[1] ?? '', slashed[2]);
  return new RegExp(source);
}

const patternList = stringList.superRefine((patterns, ctx) => {
  patterns.forEach((pattern, index) => {
    try {
      parsePattern(pattern);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: patterns.length > 1 ? [index] : [],
        message: `invalid regular expression ${JSON.stringify(pattern)}: ${(error as Error).message}`,
      });
    }
  });
});

const serverSchema = z
  .strictObject({
    command: z.string().min(1).optional(),
    args: z.array(scalar).optional(),
    env: z.record(z.string(), scalar).optional(),
    cwd: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    headers: z.record(z.string(), scalar).optional(),
  })
  .superRefine((server, ctx) => {
    const stdioKeys = ['command', 'args', 'env', 'cwd'] as const;
    const httpKeys = ['headers'] as const;
    if (server.command && server.url) {
      ctx.addIssue({
        code: 'custom',
        message: 'set either "command" (stdio) or "url" (HTTP), not both',
      });
      return;
    }
    if (!server.command && !server.url) {
      ctx.addIssue({ code: 'custom', message: 'set "command" (stdio) or "url" (HTTP)' });
      return;
    }
    if (server.url) {
      for (const key of stdioKeys) {
        if (server[key] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `"${key}" only applies to a stdio server (one with "command")`,
          });
        }
      }
    } else {
      for (const key of httpKeys) {
        if (server[key] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `"${key}" only applies to an HTTP server (one with "url")`,
          });
        }
      }
    }
  });

const expectSchema = z.strictObject({
  isError: z.boolean().optional(),
  match: z.unknown().optional(),
  contains: stringList.optional(),
  matches: patternList.optional(),
});

const fixtureSchema = z.strictObject({
  name: z.string().min(1).optional(),
  tool: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
  expect: expectSchema.optional(),
  timeout: positiveMs.optional(),
  snapshot: z.boolean().optional(),
});

const configSchema = z.strictObject({
  server: serverSchema.optional(),
  snapshot: z.string().min(1).optional(),
  strict: z.boolean().optional(),
  timeouts: z
    .strictObject({
      connect: positiveMs.optional(),
      list: positiveMs.optional(),
      call: positiveMs.optional(),
    })
    .optional(),
  fixtures: z.array(fixtureSchema).optional(),
});

type RawConfig = z.infer<typeof configSchema>;

const KNOWN_KEYS: Record<string, string[]> = {
  top: Object.keys(configSchema.shape),
  server: ['command', 'args', 'env', 'cwd', 'url', 'headers'],
  timeouts: ['connect', 'list', 'call'],
  fixture: Object.keys(fixtureSchema.shape),
  expect: Object.keys(expectSchema.shape),
};

function keyContext(path: PropertyKey[]): string | undefined {
  if (path.length === 0) return 'top';
  if (path.length === 1 && (path[0] === 'server' || path[0] === 'timeouts')) return path[0];
  if (path[0] === 'fixtures' && path.length === 2) return 'fixture';
  if (path[0] === 'fixtures' && path.length === 3 && path[2] === 'expect') return 'expect';
  return undefined;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = row[j] ?? 0;
      row[j] = Math.min(
        (row[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = temp;
    }
  }
  return row[b.length] ?? 0;
}

function suggest(key: string, known: string[]): string {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of known) {
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  if (best && bestDistance <= Math.max(2, Math.floor(key.length / 3))) {
    return ` (did you mean "${best}"?)`;
  }
  return ` (expected one of: ${known.join(', ')})`;
}

/** Formats a Zod path the way it reads in YAML: fixtures[2].expect.contains */
export function formatPath(path: PropertyKey[]): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`;
    else out += out === '' ? String(part) : `.${String(part)}`;
  }
  return out === '' ? '(top level)' : out;
}

function formatIssues(error: z.ZodError): string[] {
  const lines: string[] = [];
  for (const issue of error.issues) {
    const where = formatPath(issue.path);
    if (issue.code === 'unrecognized_keys') {
      const context = keyContext(issue.path);
      const known = context ? KNOWN_KEYS[context] : undefined;
      for (const key of issue.keys) {
        lines.push(`${where}: unknown key "${key}"${known ? suggest(key, known) : ''}`);
      }
    } else if (issue.code === 'invalid_type' && issue.input === undefined) {
      lines.push(`${where}: is required`);
    } else {
      lines.push(`${where}: ${issue.message}`);
    }
  }
  return lines;
}

const ENV_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Replaces `${NAME}` and `${NAME:-default}` with values from `env`.
 * Unset variables without a default are reported through `missing`.
 */
export function interpolate(
  value: string,
  env: NodeJS.ProcessEnv,
  missing: (name: string) => void,
): string {
  return value.replace(ENV_PATTERN, (_, name: string, fallback: string | undefined) => {
    const found = env[name];
    if (found !== undefined && found !== '') return found;
    if (fallback !== undefined) return fallback;
    missing(name);
    return '';
  });
}

function interpolateServer(
  server: NonNullable<RawConfig['server']>,
  env: NodeJS.ProcessEnv,
  dir: string,
): { target: ServerTarget; issues: string[] } {
  const issues: string[] = [];
  const sub = (path: string, value: string) =>
    interpolate(value, env, (name) =>
      issues.push(
        `${path}: environment variable ${name} is not set (use \${${name}:-default} for a fallback)`,
      ),
    );
  const mapValues = (path: string, record: Record<string, string> | undefined) =>
    record
      ? Object.fromEntries(Object.entries(record).map(([k, v]) => [k, sub(`${path}.${k}`, v)]))
      : undefined;

  if (server.url) {
    const url = sub('server.url', server.url);
    if (issues.length === 0) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          issues.push(
            `server.url: must start with http:// or https://, got ${JSON.stringify(url)}`,
          );
        }
      } catch {
        issues.push(`server.url: not a valid URL: ${JSON.stringify(url)}`);
      }
    }
    const headers = mapValues('server.headers', server.headers);
    return { target: headers ? { url, headers } : { url }, issues };
  }

  const target: ServerTarget = {
    command: sub('server.command', server.command ?? ''),
    args: (server.args ?? []).map((arg, i) => sub(`server.args[${i}]`, arg)),
    cwd: resolve(dir, sub('server.cwd', server.cwd ?? '.')),
  };
  const env2 = mapValues('server.env', server.env);
  if (env2) target.env = env2;
  return { target, issues };
}

/**
 * Validates a parsed probe.yaml object. `dir` is where relative paths resolve from.
 * Throws a ConfigError listing every problem found.
 */
export function parseConfig(
  input: unknown,
  options: { dir: string; path?: string; env?: NodeJS.ProcessEnv },
): ProbeConfig {
  const label = options.path ?? 'config';
  const parsed = configSchema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new ConfigError(`${label} is not valid:`, formatIssues(parsed.error));
  }
  const raw = parsed.data;
  const issues: string[] = [];

  let server: ServerTarget | undefined;
  if (raw.server) {
    const result = interpolateServer(raw.server, options.env ?? process.env, options.dir);
    server = result.target;
    issues.push(...result.issues);
  }

  const seen = new Map<string, number>();
  const fixtures: Fixture[] = (raw.fixtures ?? []).map((f, index) => {
    const name = f.name ?? f.tool;
    const first = seen.get(name);
    if (first !== undefined) {
      issues.push(
        `fixtures[${index}]: name ${JSON.stringify(name)} is already used by fixtures[${first}]; give each fixture a unique "name"`,
      );
    } else {
      seen.set(name, index);
    }
    const fixture: Fixture = { name, tool: f.tool };
    if (f.arguments) fixture.arguments = f.arguments;
    if (f.expect) {
      fixture.expect = {};
      if (f.expect.isError !== undefined) fixture.expect.isError = f.expect.isError;
      if (f.expect.match !== undefined) fixture.expect.match = f.expect.match;
      if (f.expect.contains) fixture.expect.contains = f.expect.contains;
      if (f.expect.matches) fixture.expect.matches = f.expect.matches;
    }
    if (f.timeout !== undefined) fixture.timeout = f.timeout;
    if (f.snapshot !== undefined) fixture.snapshot = f.snapshot;
    return fixture;
  });

  if (issues.length > 0) throw new ConfigError(`${label} is not valid:`, issues);

  const config: ProbeConfig = {
    dir: options.dir,
    snapshot: resolve(options.dir, raw.snapshot ?? DEFAULT_SNAPSHOT_FILE),
    strict: raw.strict ?? false,
    timeouts: { ...raw.timeouts },
    fixtures,
  };
  if (options.path) config.path = options.path;
  if (server) config.server = server;
  return config;
}

/** Reads and validates a YAML config file. Throws a ConfigError on any problem. */
export function loadConfigFile(
  path: string,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): ProbeConfig {
  const absolute = resolve(options.cwd ?? process.cwd(), path);
  let text: string;
  try {
    text = readFileSync(absolute, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new ConfigError(
      code === 'ENOENT'
        ? `Config file not found: ${path}`
        : `Could not read ${path}: ${(error as Error).message}`,
    );
  }
  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    throw new ConfigError(
      `${path} is not valid YAML:`,
      doc.errors.map((e) => e.message.split('\n')[0] ?? e.message),
    );
  }
  const parseOptions: { dir: string; path: string; env?: NodeJS.ProcessEnv } = {
    dir: dirname(absolute),
    path,
  };
  if (options.env) parseOptions.env = options.env;
  return parseConfig(doc.toJS(), parseOptions);
}

/** Finds probe.yaml (then mcpos-probe.yaml) in `dir` and returns its file name. */
export function findConfigFile(dir: string): string | undefined {
  return CONFIG_FILE_NAMES.find((name) => existsSync(resolve(dir, name)));
}

/**
 * Loads the config at `path`, or the first default config file in `cwd`.
 * Returns an empty config when there is no file and no path was given.
 */
export function loadConfig(path?: string, cwd = process.cwd()): ProbeConfig {
  if (path) return loadConfigFile(path, { cwd });
  const found = findConfigFile(cwd);
  if (found) return loadConfigFile(found, { cwd });
  return parseConfig({}, { dir: cwd });
}
