import { TimeoutError } from './errors.js';

/**
 * Runs `run` with an AbortSignal and rejects with a TimeoutError after `ms`.
 * The signal is aborted on timeout so the SDK can cancel the request.
 */
export async function withTimeout<T>(
  step: string,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new TimeoutError(step, ms);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns a deep copy with object keys sorted, so JSON.stringify output is
 * stable no matter which order a server sends fields in.
 */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child !== undefined) out[key] = sortKeysDeep(child);
    }
    return out;
  }
  return value;
}

/** JSON with sorted keys, two space indent and a trailing newline. */
export function stableStringify(value: unknown): string {
  return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

/** Keeps the end of a growing text stream, such as a server's stderr. */
export class TailBuffer {
  private text = '';

  constructor(private readonly maxChars = 8_000) {}

  push(chunk: string): void {
    this.text += chunk;
    if (this.text.length > this.maxChars) this.text = this.text.slice(-this.maxChars);
  }

  lines(max = 40): string[] {
    return this.text
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .slice(-max);
  }

  toString(): string {
    return this.lines().join('\n');
  }
}

export function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}
