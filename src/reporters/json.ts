import type { RunResult } from '../check.js';
import { VERSION } from '../probe.js';

/** Renders a run as JSON. The shape is RunResult plus the probe version. */
export function renderJson(result: RunResult): string {
  return `${JSON.stringify({ mcposProbe: VERSION, ...result }, null, 2)}\n`;
}
