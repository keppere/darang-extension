// ──────────────────────────────────────────────
// family/keywords.ts — shared SQLite-family keyword, type, phrase and function lists.
// SQLite, D1 (which runs SQLite under the hood) and Elasticsearch's SQL keyword base share these.
// ──────────────────────────────────────────────

import {
  ANSI_AGGREGATES,
  ANSI_SCALAR,
  ANSI_WINDOW,
  fn,
  type SqlFunctionDef
} from '@host/renderer/sqlKeywords';

export const SQLITE_FAMILY_KEYWORDS = [
  'ABORT',
  'ATTACH',
  'AUTOINCREMENT',
  'CONFLICT',
  'DETACH',
  'DO',
  'EXCLUSIVE',
  'GLOB',
  'IMMEDIATE',
  'INDEXED',
  'NOTHING',
  'OFFSET',
  'PRAGMA',
  'RAISE',
  'REGEXP',
  'REINDEX',
  'RETURNING',
  'TEMP',
  'VACUUM',
  'VIRTUAL',
  'WITHOUT'
];

export const SQLITE_FAMILY_TYPES = ['BLOB', 'INTEGER', 'NUMERIC', 'REAL', 'TEXT'];

export const SQLITE_FAMILY_AUTOCOMPLETE_PHRASES = [
  'ON CONFLICT DO NOTHING',
  'ON CONFLICT DO UPDATE SET',
  'INSERT OR REPLACE INTO'
];

const ownFunctions: SqlFunctionDef[] = [
  // ── Aggregate ──
  fn(
    'GROUP_CONCAT',
    ['expr', 'separator'],
    'aggregate',
    'Concatenates values from the group into one string.'
  ),
  fn(
    'STRING_AGG',
    ['expr', 'separator'],
    'aggregate',
    'Concatenates values with a separator. SQLite 3.44+.'
  ),
  fn(
    'TOTAL',
    ['expr'],
    'aggregate',
    'Sum of the group, always returning a float and 0.0 when empty.'
  ),
  fn('JSON_GROUP_ARRAY', ['expr'], 'aggregate', 'Aggregates the group into a JSON array.'),
  fn(
    'JSON_GROUP_OBJECT',
    ['key', 'value'],
    'aggregate',
    'Aggregates key/value pairs into a JSON object.'
  ),

  // ── JSON ──
  fn('JSON', ['value'], 'json', 'Validates and minifies a JSON string.'),
  fn(
    'JSON_EXTRACT',
    ['json', 'path'],
    'json',
    'Extracts data at the given path. Shorthand: `->` and `->>`.',
    "JSON_EXTRACT(${1:json}, '${2:$.key}')$0"
  ),
  fn('JSON_ARRAY', ['value'], 'json', 'Builds a JSON array from the arguments.'),
  fn('JSON_OBJECT', ['key', 'value'], 'json', 'Builds a JSON object from key/value pairs.'),
  fn('JSON_ARRAY_LENGTH', ['json', 'path'], 'json', 'Number of elements in a JSON array.'),
  fn(
    'JSON_INSERT',
    ['json', 'path', 'value'],
    'json',
    'Inserts values only where the path does not exist.'
  ),
  fn(
    'JSON_REPLACE',
    ['json', 'path', 'value'],
    'json',
    'Replaces values only where the path exists.'
  ),
  fn(
    'JSON_SET',
    ['json', 'path', 'value'],
    'json',
    'Inserts or replaces values at the given path.'
  ),
  fn('JSON_REMOVE', ['json', 'path'], 'json', 'Removes data at the given path.'),
  fn('JSON_PATCH', ['target', 'patch'], 'json', 'RFC 7396 merge patch of two JSON objects.'),
  fn(
    'JSON_TYPE',
    ['json', 'path'],
    'json',
    "Type of the value at the path, e.g. 'object' or 'array'."
  ),
  fn('JSON_VALID', ['json'], 'json', 'Whether the argument is well-formed JSON.'),
  fn('JSON_QUOTE', ['value'], 'json', 'Converts an SQL value to its JSON representation.'),
  fn(
    'JSON_EACH',
    ['json', 'path'],
    'json',
    'Table-valued function expanding one level of JSON into rows.'
  ),
  fn(
    'JSON_TREE',
    ['json', 'path'],
    'json',
    'Table-valued function walking the whole JSON tree as rows.'
  ),

  // ── String ──
  fn('CONCAT', ['str1', 'str2'], 'string', 'Concatenates the arguments. SQLite 3.44+.'),
  fn(
    'CONCAT_WS',
    ['separator', 'str1', 'str2'],
    'string',
    'Concatenates with a separator. SQLite 3.44+.'
  ),
  fn(
    'SUBSTR',
    ['str', 'start', 'length'],
    'string',
    'Extracts a substring starting at a 1-based position.'
  ),
  fn(
    'INSTR',
    ['str', 'substr'],
    'string',
    '1-based position of the first occurrence, or 0 if absent.'
  ),
  fn('LENGTH', ['str'], 'string', 'Characters in a text value, or bytes in a blob.'),
  fn('OCTET_LENGTH', ['str'], 'string', 'Length in bytes.'),
  fn('PRINTF', ['format', 'args'], 'string', 'Formats values using printf-style placeholders.'),
  fn('FORMAT', ['format', 'args'], 'string', 'Alias of printf. SQLite 3.38+.'),
  fn('QUOTE', ['value'], 'string', 'Quotes a value for safe inclusion in SQL text.'),
  fn('HEX', ['blob'], 'string', 'Hexadecimal representation of a blob.'),
  fn('UNHEX', ['str'], 'string', 'Decodes a hexadecimal string to a blob. SQLite 3.41+.'),
  fn('CHAR', ['code'], 'string', 'String built from the given Unicode code points.'),
  fn('UNICODE', ['str'], 'string', 'Code point of the first character.'),
  fn('SOUNDEX', ['str'], 'string', 'Soundex phonetic key. Requires SQLITE_SOUNDEX.'),
  fn('GLOB', ['pattern', 'str'], 'string', 'Unix glob-style pattern match.'),
  fn(
    'LIKELIHOOD',
    ['expr', 'probability'],
    'string',
    'Query-planner hint about how often expr is true.'
  ),

  // ── Date & time ──
  fn('DATE', ['timevalue', 'modifier'], 'datetime', "Date as 'YYYY-MM-DD'.", "DATE(${1:'now'})$0"),
  fn('TIME', ['timevalue', 'modifier'], 'datetime', "Time as 'HH:MM:SS'.", "TIME(${1:'now'})$0"),
  fn(
    'DATETIME',
    ['timevalue', 'modifier'],
    'datetime',
    "Date and time as 'YYYY-MM-DD HH:MM:SS'.",
    "DATETIME(${1:'now'})$0"
  ),
  fn(
    'JULIANDAY',
    ['timevalue', 'modifier'],
    'datetime',
    'Julian day number for the given time value.'
  ),
  fn(
    'UNIXEPOCH',
    ['timevalue', 'modifier'],
    'datetime',
    'Seconds since the Unix epoch. SQLite 3.38+.'
  ),
  fn(
    'STRFTIME',
    ['format', 'timevalue', 'modifier'],
    'datetime',
    'Formats a time value using strftime placeholders.',
    "STRFTIME('${1:%Y-%m-%d}', ${2:'now'})$0"
  ),
  fn(
    'TIMEDIFF',
    ['time1', 'time2'],
    'datetime',
    'Difference between two time values. SQLite 3.46+.'
  ),

  // ── Numeric (requires SQLITE_ENABLE_MATH_FUNCTIONS, on by default since 3.35) ──
  fn('CEIL', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('CEILING', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('FLOOR', ['num'], 'numeric', 'Largest integer not greater than the argument.'),
  fn('MOD', ['n', 'm'], 'numeric', 'Remainder of n divided by m.'),
  fn('POW', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('POWER', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('SQRT', ['num'], 'numeric', 'Square root.'),
  fn('EXP', ['num'], 'numeric', 'e raised to the given power.'),
  fn('LN', ['num'], 'numeric', 'Natural logarithm.'),
  fn('LOG', ['num'], 'numeric', 'Base-10 logarithm, or logarithm to a given base.'),
  fn('LOG2', ['num'], 'numeric', 'Base-2 logarithm.'),
  fn('LOG10', ['num'], 'numeric', 'Base-10 logarithm.'),
  fn('TRUNC', ['num'], 'numeric', 'Truncates toward zero.'),
  fn('SIGN', ['num'], 'numeric', 'Sign of the argument: -1, 0 or 1.'),
  fn('PI', [], 'numeric', 'The constant pi.'),
  fn('RANDOM', [], 'numeric', 'Pseudo-random 64-bit signed integer.'),
  fn('RANDOMBLOB', ['n'], 'numeric', 'Blob of n pseudo-random bytes.'),
  fn('DEGREES', ['radians'], 'numeric', 'Converts radians to degrees.'),
  fn('RADIANS', ['degrees'], 'numeric', 'Converts degrees to radians.'),

  // ── Conditional & system ──
  fn('IFNULL', ['expr', 'fallback'], 'conditional', 'Returns the fallback when expr is NULL.'),
  fn(
    'IIF',
    ['condition', 'then', 'else'],
    'conditional',
    'Returns then when the condition is true, otherwise else.'
  ),
  fn('TYPEOF', ['expr'], 'system', "Storage class of the value, e.g. 'integer' or 'text'."),
  fn('CHANGES', [], 'system', 'Rows changed by the most recent statement.'),
  fn('TOTAL_CHANGES', [], 'system', 'Rows changed since the connection was opened.'),
  fn('LAST_INSERT_ROWID', [], 'system', 'Rowid of the most recent successful INSERT.'),
  fn('ZEROBLOB', ['n'], 'system', 'Blob of n zero bytes.'),
  fn('SQLITE_VERSION', [], 'system', 'SQLite library version string.')
];

export const SQLITE_FAMILY_FUNCTIONS: SqlFunctionDef[] = [
  ...ANSI_AGGREGATES,
  ...ANSI_WINDOW,
  ...ANSI_SCALAR,
  ...ownFunctions
];
