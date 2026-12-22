/** A plain object or class instance: not null, not an array. Narrows to a string-keyed record for reading unknown JSON, YAML or driver output. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
