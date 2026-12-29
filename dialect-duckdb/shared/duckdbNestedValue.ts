import { GENERIC_SQL_VALUE_STRATEGY, type SqlValueStrategy } from '@host/shared/dialects';

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The grid has a UNION as `{ tag, value }`; the engine takes `{ [tag]: value }`. */
function unionMember(parsed: object): object {
  const isTagged = 'tag' in parsed && 'value' in parsed && typeof parsed.tag === 'string';
  return isTagged ? { [String(parsed.tag)]: parsed.value } : parsed;
}

/** Whether the type itself is a UNION, and not a list of them: its parentheses close at the end. */
function isUnion(type: string): boolean {
  return /^\s*UNION\s*\(/i.test(type) && /\)\s*$/.test(type);
}

/**
 * The JSON a MAP or UNION column (also one inside a list or struct) is written from, or null when `text` is not JSON or the type
 * needs none. The engine reads these only from a JSON value: a cast from text refuses it, or stores the text itself in the
 * VARCHAR member of a UNION.
 */
export function nestedValueJson(text: string, type: string): string | null {
  if (!/\b(?:MAP|UNION)\s*\(/i.test(type)) return null;
  const parsed = parsedJson(text);
  if (typeof parsed !== 'object' || parsed === null) return null;
  return isUnion(type) ? JSON.stringify(unionMember(parsed)) : text;
}

export const duckdbValueStrategy: SqlValueStrategy = {
  ...GENERIC_SQL_VALUE_STRATEGY,
  verbatimLiteral(value, columnType) {
    if (!columnType || typeof value !== 'object' || value === null) return null;
    const json = nestedValueJson(JSON.stringify(value), columnType);
    return json === null ? null : `CAST('${json.replaceAll("'", "''")}'::JSON AS ${columnType})`;
  }
};
