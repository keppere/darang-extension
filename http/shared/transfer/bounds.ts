import { isRecord } from '@shared/utils/guards';
import { utf8ByteLength } from '@shared/utils/utf8Size';

export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_DEPTH = 100;
export const MAX_IMPORT_ITEMS = 20_000;

export type BoundedJsonResult = { ok: true; value: unknown } | { ok: false; message: string };

/** Rejects text larger than 20 MB in UTF-8 without allocating for oversized inputs. */
export function checkByteLimit(text: string): string | undefined {
  if (text.length > MAX_IMPORT_BYTES) {
    return 'The input is larger than the 20 MB import limit.';
  }
  if (text.length * 3 <= MAX_IMPORT_BYTES) return undefined;
  if (utf8ByteLength(text) > MAX_IMPORT_BYTES) {
    return 'The input is larger than the 20 MB import limit.';
  }
  return undefined;
}

/**
 * Iterative bracket-depth scan run before `JSON.parse`, so deeply nested input fails cleanly
 * instead of overflowing the V8 parser stack.
 */
export function checkJsonDepth(text: string, maxDepth = MAX_IMPORT_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92) escaped = true;
      else if (ch === 34) inString = false;
      continue;
    }
    if (ch === 34) {
      inString = true;
    } else if (ch === 123 || ch === 91) {
      depth++;
      if (depth > maxDepth) return false;
    } else if (ch === 125 || ch === 93) {
      if (depth > 0) depth--;
    }
  }
  return true;
}

/** Parses untrusted JSON text within the size and nesting depth limits, never throwing. */
export function parseBoundedJson(text: unknown): BoundedJsonResult {
  if (typeof text !== 'string') {
    return { ok: false, message: 'Input must be text.' };
  }
  const sizeError = checkByteLimit(text);
  if (sizeError) return { ok: false, message: sizeError };
  if (!checkJsonDepth(text, MAX_IMPORT_DEPTH)) {
    return { ok: false, message: 'The JSON input is nested too deeply.' };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, message: 'The input is not valid JSON.' };
  }
}

export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Iterative deep clone of a parsed JSON record that strips prototype-polluting keys.
 * Used when preserving unknown `original` auth/body objects safely.
 */
export function sanitizeRecord(input: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const stack: Array<
    | { kind: 'record'; source: Record<string, unknown>; target: Record<string, unknown> }
    | { kind: 'array'; source: unknown[]; target: unknown[] }
  > = [{ kind: 'record', source: input, target: root }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === 'record') {
      for (const key of Object.keys(frame.source)) {
        if (UNSAFE_KEYS.has(key) || !Object.hasOwn(frame.source, key)) continue;
        const val = frame.source[key];
        if (Array.isArray(val)) {
          const next: unknown[] = [];
          frame.target[key] = next;
          stack.push({ kind: 'array', source: val, target: next });
        } else if (isRecord(val)) {
          const next: Record<string, unknown> = {};
          frame.target[key] = next;
          stack.push({ kind: 'record', source: val, target: next });
        } else {
          frame.target[key] = val;
        }
      }
    } else {
      for (const val of frame.source) {
        if (Array.isArray(val)) {
          const next: unknown[] = [];
          frame.target.push(next);
          stack.push({ kind: 'array', source: val, target: next });
        } else if (isRecord(val)) {
          const next: Record<string, unknown> = {};
          frame.target.push(next);
          stack.push({ kind: 'record', source: val, target: next });
        } else {
          frame.target.push(val);
        }
      }
    }
  }
  return root;
}
