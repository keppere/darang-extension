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

/** The key and value types of a MAP, or null for another type. */
function mapTypes(type: string): [key: string, value: string] | null {
  const inner = /^\s*MAP\s*\(([\s\S]*)\)\s*$/i.exec(type)?.[1];
  if (inner === undefined) return null;
  let depth = 0;
  let quote: string | undefined;
  for (const [at, char] of [...inner].entries()) {
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) {
      return [[...inner].slice(0, at).join(''), [...inner].slice(at + 1).join('')];
    }
  }
  return null;
}

const isEntry = (item: unknown): boolean =>
  typeof item === 'object' && item !== null && 'key' in item && 'value' in item;

/** How a nested value is written: its JSON, and the SQL that makes the value of `argument`, which holds that JSON. */
export interface NestedValueCast {
  json: string;
  sql: (argument: string) => string;
}

/**
 * How a MAP or UNION column (also one inside a list or struct) is written, or null when `text` is not JSON or the type
 * needs none. The engine reads these only from a JSON value: a cast from text refuses it, or stores the text itself in the
 * VARCHAR member of a UNION. A MAP whose keys are nested is a list of `{ key, value }`, which it reads as entries.
 */
export function nestedValueCast(text: string, type: string): NestedValueCast | null {
  if (!/\b(?:MAP|UNION)\s*\(/i.test(type)) return null;
  const parsed = parsedJson(text);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const entryTypes = Array.isArray(parsed) && parsed.every(isEntry) ? mapTypes(type) : null;
  if (entryTypes) {
    const [key, value] = entryTypes;
    const entries = `STRUCT("key" ${key.trim()}, "value" ${value.trim()})[]`;
    return {
      json: text,
      sql: argument =>
        `CAST(map_from_entries(CAST(CAST(${argument} AS JSON) AS ${entries})) AS ${type})`
    };
  }
  return {
    json: isUnion(type) ? JSON.stringify(unionMember(parsed)) : text,
    sql: argument => `CAST(CAST(${argument} AS JSON) AS ${type})`
  };
}

/** The literal of a nested value, or null when the type needs none of its own. */
export function nestedValueLiteral(value: unknown, type: string | undefined): string | null {
  if (!type || value === null || value === undefined) return null;
  const cast = nestedValueCast(typeof value === 'string' ? value : JSON.stringify(value), type);
  return cast && cast.sql(`'${cast.json.replaceAll("'", "''")}'`);
}

export const duckdbValueStrategy: SqlValueStrategy = {
  ...GENERIC_SQL_VALUE_STRATEGY,
  verbatimLiteral: (value, columnType) =>
    typeof value === 'object' ? nestedValueLiteral(value, columnType) : null
};
