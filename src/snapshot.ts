import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

import { ConfigError } from './errors.js';
import type { CallToolResult, ProbeReport, Tool } from './types.js';
import { isPlainObject, sortKeysDeep, stableStringify } from './util.js';

/** Bumped when the snapshot format changes in a way older versions cannot read. */
export const SNAPSHOT_FORMAT = 1;

export interface SnapshotTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
}

export interface SnapshotFixture {
  name: string;
  tool: string;
  /** The normalized tool result, or the error message when the call threw. */
  result?: unknown;
  error?: string;
}

export interface Snapshot {
  mcposProbeSnapshot: number;
  tools: SnapshotTool[];
  fixtures: SnapshotFixture[];
}

/**
 * Removes fields that change between runs or carry no contract: `_meta`
 * anywhere, and the order of `required` arrays in JSON Schemas.
 */
export function normalize(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalize(item));
    if (key === 'required' && items.every((item) => typeof item === 'string')) {
      return [...(items as string[])].sort();
    }
    return items;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '_meta' || v === undefined) continue;
      out[k] = normalize(v, k);
    }
    return out;
  }
  return value;
}

function snapshotTool(tool: Tool): SnapshotTool {
  const out: SnapshotTool = { name: tool.name, inputSchema: normalize(tool.inputSchema) };
  if (tool.title !== undefined) out.title = tool.title;
  if (tool.description !== undefined) out.description = tool.description;
  if (tool.outputSchema !== undefined) out.outputSchema = normalize(tool.outputSchema);
  if (tool.annotations !== undefined) out.annotations = normalize(tool.annotations);
  return out;
}

function snapshotResult(result: CallToolResult): unknown {
  const out: Record<string, unknown> = { content: normalize(result.content ?? []) };
  if (result.structuredContent !== undefined)
    out.structuredContent = normalize(result.structuredContent);
  if (result.isError === true) out.isError = true;
  return out;
}

/** Builds a stable snapshot from a probe report: sorted, with volatile fields removed. */
export function buildSnapshot(report: ProbeReport): Snapshot {
  const tools = report.tools.map(snapshotTool).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const fixtures = report.fixtures
    .filter((f) => f.snapshot)
    .map((f): SnapshotFixture => {
      const out: SnapshotFixture = { name: f.name, tool: f.tool };
      if (f.result) out.result = snapshotResult(f.result);
      else if (f.error !== undefined) out.error = f.error;
      return out;
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return sortKeysDeep({ mcposProbeSnapshot: SNAPSHOT_FORMAT, tools, fixtures }) as Snapshot;
}

export function serializeSnapshot(snapshot: Snapshot): string {
  return stableStringify(snapshot);
}

const snapshotSchema = z.object({
  mcposProbeSnapshot: z.number().int(),
  tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown() }).passthrough()),
  fixtures: z.array(z.object({ name: z.string(), tool: z.string() }).passthrough()).default([]),
});

/** Reads a snapshot file. Returns undefined when the file does not exist. */
export function readSnapshot(path: string): Snapshot | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError(`Could not read snapshot ${path}: ${(error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Snapshot ${path} is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = snapshotSchema.safeParse(json);
  if (!parsed.success) {
    throw new ConfigError(
      `Snapshot ${path} is not an mcpOS Probe snapshot. Run "mcpos-probe update" to write a new one.`,
    );
  }
  if (parsed.data.mcposProbeSnapshot > SNAPSHOT_FORMAT) {
    throw new ConfigError(
      `Snapshot ${path} uses format ${parsed.data.mcposProbeSnapshot}, but this version of mcpOS Probe reads format ${SNAPSHOT_FORMAT}. Upgrade mcpos-probe.`,
    );
  }
  return parsed.data as unknown as Snapshot;
}

export function writeSnapshot(path: string, snapshot: Snapshot): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeSnapshot(snapshot));
}

export type ChangeKind =
  | 'tool-removed'
  | 'tool-added'
  | 'input-schema-changed'
  | 'output-schema-changed'
  | 'description-changed'
  | 'tool-metadata-changed'
  | 'fixture-result-changed'
  | 'fixture-added'
  | 'fixture-removed';

export interface Change {
  kind: ChangeKind;
  /** Errors fail `check`. Warnings fail it only with `strict`. */
  severity: 'error' | 'warning';
  /** The tool or fixture name. */
  subject: string;
  message: string;
  /** Field-level differences, such as `properties.b.type: "number" -> "string"`. */
  details: string[];
}

const MAX_DETAILS = 20;

function show(value: unknown): string {
  if (value === undefined) return '(none)';
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Lists the paths where two JSON values differ, such as `properties.a.type: "number" -> "string"`. */
export function diffJson(before: unknown, after: unknown, path = '', out: string[] = []): string[] {
  if (out.length >= MAX_DETAILS) return out;
  const label = path === '' ? '(root)' : path;
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      diffJson(before[key], after[key], path === '' ? key : `${path}.${key}`, out);
    }
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    before.forEach((item, i) => {
      diffJson(item, after[i], `${path}[${i}]`, out);
    });
    return out;
  }
  if (JSON.stringify(sortKeysDeep(before)) !== JSON.stringify(sortKeysDeep(after))) {
    out.push(`${label}: ${show(before)} -> ${show(after)}`);
  }
  return out;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeysDeep(a)) === JSON.stringify(sortKeysDeep(b));
}

/**
 * Compares a saved snapshot with a fresh one.
 *
 * Errors: a tool was removed, or a tool's input or output schema changed.
 * Warnings: a tool was added, a description or other tool metadata changed,
 * or a fixture result changed (failed expectations are reported separately).
 * With `strict`, every warning becomes an error.
 */
export function diffSnapshots(
  saved: Snapshot,
  current: Snapshot,
  options: { strict?: boolean } = {},
): Change[] {
  const warn: Change['severity'] = options.strict ? 'error' : 'warning';
  const changes: Change[] = [];
  const savedTools = new Map(saved.tools.map((t) => [t.name, t]));
  const currentTools = new Map(current.tools.map((t) => [t.name, t]));

  for (const [name, before] of savedTools) {
    const after = currentTools.get(name);
    if (!after) {
      changes.push({
        kind: 'tool-removed',
        severity: 'error',
        subject: name,
        message: `tool removed: ${name}`,
        details: [],
      });
      continue;
    }
    if (!same(before.inputSchema, after.inputSchema)) {
      changes.push({
        kind: 'input-schema-changed',
        severity: 'error',
        subject: name,
        message: `input schema changed: ${name}`,
        details: diffJson(before.inputSchema, after.inputSchema),
      });
    }
    if (!same(before.outputSchema, after.outputSchema)) {
      changes.push({
        kind: 'output-schema-changed',
        severity: 'error',
        subject: name,
        message: `output schema changed: ${name}`,
        details: diffJson(before.outputSchema, after.outputSchema),
      });
    }
    if (before.description !== after.description) {
      changes.push({
        kind: 'description-changed',
        severity: warn,
        subject: name,
        message: `description changed: ${name}`,
        details: [`${show(before.description)} -> ${show(after.description)}`],
      });
    }
    if (!same(before.title, after.title) || !same(before.annotations, after.annotations)) {
      changes.push({
        kind: 'tool-metadata-changed',
        severity: warn,
        subject: name,
        message: `title or annotations changed: ${name}`,
        details: diffJson(
          { title: before.title, annotations: before.annotations },
          { title: after.title, annotations: after.annotations },
        ),
      });
    }
  }
  for (const name of currentTools.keys()) {
    if (!savedTools.has(name)) {
      changes.push({
        kind: 'tool-added',
        severity: warn,
        subject: name,
        message: `tool added: ${name}`,
        details: [],
      });
    }
  }

  const savedFixtures = new Map(saved.fixtures.map((f) => [f.name, f]));
  const currentFixtures = new Map(current.fixtures.map((f) => [f.name, f]));
  for (const [name, before] of savedFixtures) {
    const after = currentFixtures.get(name);
    if (!after) {
      changes.push({
        kind: 'fixture-removed',
        severity: warn,
        subject: name,
        message: `fixture no longer in the snapshot: ${name}`,
        details: [],
      });
      continue;
    }
    const beforeValue = { result: before.result, error: before.error, tool: before.tool };
    const afterValue = { result: after.result, error: after.error, tool: after.tool };
    if (!same(beforeValue, afterValue)) {
      changes.push({
        kind: 'fixture-result-changed',
        severity: warn,
        subject: name,
        message: `fixture result changed: ${name}`,
        details: diffJson(beforeValue, afterValue),
      });
    }
  }
  for (const name of currentFixtures.keys()) {
    if (!savedFixtures.has(name)) {
      changes.push({
        kind: 'fixture-added',
        severity: warn,
        subject: name,
        message: `fixture added: ${name}`,
        details: [],
      });
    }
  }

  return changes;
}
