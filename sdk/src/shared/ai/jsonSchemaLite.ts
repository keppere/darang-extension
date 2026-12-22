// ──────────────────────────────────────────────
// A small JSON Schema subset, enough to describe and check what the assistant sends to the app.
//
// Supported: type (string | number | integer | boolean | object | array), properties, required,
// items, enum, minItems, minLength. Unknown properties are allowed: a model that adds a harmless
// extra field should not have its proposal thrown out. Nothing here is a dependency of the
// renderer bundle or the main process beyond this file.
// ──────────────────────────────────────────────

export interface LiteSchema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  description?: string;
  properties?: Record<string, LiteSchema>;
  required?: readonly string[];
  items?: LiteSchema;
  enum?: readonly (string | number | boolean)[];
  minItems?: number;
  minLength?: number;
}

const typeOf = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;

/** Most problems reported for one value: enough to fix it, not a wall of text. */
const MAX_PROBLEMS = 8;

/**
 * Check `value` against `schema`. Returns one line per problem, each starting with the path of
 * the offending field (`widgets[0].sql: required`). An empty list means it fits.
 */
export function validateLite(value: unknown, schema: LiteSchema, path = ''): string[] {
  const problems: string[] = [];
  walk(value, schema, path, problems);
  return problems;
}

function walk(value: unknown, schema: LiteSchema, path: string, out: string[]): void {
  if (out.length >= MAX_PROBLEMS) return;
  const at = path || '(root)';
  const actual = typeOf(value);

  if (schema.type) {
    const ok =
      schema.type === 'integer'
        ? typeof value === 'number' && Number.isInteger(value)
        : schema.type === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : actual === schema.type;
    if (!ok) {
      out.push(`${at}: expected ${schema.type}, got ${actual}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(value as string | number | boolean)) {
    out.push(`${at}: must be one of ${schema.enum.map(v => JSON.stringify(v)).join(', ')}`);
    return;
  }
  if (typeof value === 'string' && schema.minLength && value.trim().length < schema.minLength) {
    out.push(`${at}: must not be empty`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems && value.length < schema.minItems) {
      out.push(`${at}: needs at least ${schema.minItems} item(s)`);
    }
    if (schema.items) {
      value.forEach((item, i) => walk(item, schema.items!, `${path}[${i}]`, out));
    }
    return;
  }
  if (actual === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (obj[key] === undefined || obj[key] === null) {
        if (out.length < MAX_PROBLEMS) out.push(`${path ? `${path}.` : ''}${key}: required`);
      }
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      // An optional field may be absent or null; a present one must fit.
      if (obj[key] !== undefined && obj[key] !== null) {
        walk(obj[key], sub, path ? `${path}.${key}` : key, out);
      }
    }
  }
}
