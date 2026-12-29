declare global {
  interface JSON {
    rawJSON(text: string): object;
    isRawJSON(value: unknown): boolean;
  }
}

function numberAsWritten(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value !== 'number' || context?.source === undefined) return value;
  return String(value) === context.source ? value : JSON.rawJSON(context.source);
}

/**
 * Parses JSON so that `JSON.stringify` writes every number as it was: one that a JavaScript number would change
 * (`9007199254740993`, `1.10`) is a raw JSON value.
 */
export function parseExactJson(text: string): unknown {
  return JSON.parse(text, numberAsWritten) as unknown;
}

/** The digits of a number read by `parseExactJson`, or `undefined` for anything else. */
export function numberText(value: unknown): string | undefined {
  return typeof value === 'number' || JSON.isRawJSON(value) ? JSON.stringify(value) : undefined;
}

/** An object or array, and not a raw number. */
export function isContainer(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !JSON.isRawJSON(value);
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return isContainer(value) && !Array.isArray(value);
}
