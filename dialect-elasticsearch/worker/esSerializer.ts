// ──────────────────────────────────────────────
// EsSerializer — preserves 64-bit integers outside JS's safe integer range
// (±(2^53 - 1)) as exact decimal digit strings while keeping safe numbers and
// floats as numbers.
// ──────────────────────────────────────────────

import { Serializer, errors } from '@elastic/elasticsearch';
import { errorMessage } from '@shared/utils/errors';

/** Matches a plain JSON integer literal (no decimal point or exponent). */
const JSON_INTEGER_RE = /^-?(?:0|[1-9]\d*)$/;

/** Only an integer with 16+ digits can fall outside ±(2^53 - 1) (`9007199254740991`). */
const LONG_DIGITS_RE = /\d{16}/;

function reviveUnsafeInteger(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (
    typeof value === 'number' &&
    !Number.isSafeInteger(value) &&
    typeof context?.source === 'string' &&
    JSON_INTEGER_RE.test(context.source)
  ) {
    return context.source;
  }
  return value;
}

/**
 * Custom Elasticsearch client serializer that preserves integers outside
 * `Number.isSafeInteger` as exact decimal digit strings via `JSON.parse`
 * reviver `context.source`.
 */
export class EsSerializer extends Serializer {
  override deserialize<T = unknown>(json: string): T {
    if (typeof json === 'string' && !LONG_DIGITS_RE.test(json)) {
      return super.deserialize<T>(json);
    }
    // Strip UTF-8 BOM if present, matching secure-json-parse in the base Serializer.
    const text = typeof json === 'string' && json.charCodeAt(0) === 0xfeff ? json.slice(1) : json;
    try {
      return JSON.parse(text, reviveUnsafeInteger) as T;
    } catch (err) {
      throw new errors.DeserializationError(errorMessage(err), json);
    }
  }
}
