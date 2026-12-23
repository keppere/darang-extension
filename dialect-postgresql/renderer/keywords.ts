// ──────────────────────────────────────────────
// keywords.ts — PostgreSQL keyword, type and function catalog.
// ──────────────────────────────────────────────

import {
  ANSI_AGGREGATES,
  ANSI_SCALAR,
  ANSI_WINDOW,
  fn,
  type DialectKeywordCatalog,
  type SqlFunctionDef
} from '@host/renderer/sqlKeywords';

const keywords = [
  'CONCURRENTLY',
  'CONFLICT',
  'DEFERRABLE',
  'DEFERRED',
  'DO',
  'EXCLUDE',
  'GENERATED',
  'GROUPS',
  'IDENTITY',
  'ILIKE',
  'IMMEDIATE',
  'INHERITS',
  'INITIALLY',
  'LATERAL',
  'MATERIALIZED',
  'NOTHING',
  'OFFSET',
  'OWNER',
  'RETURNING',
  'SIMILAR',
  'TABLESAMPLE',
  'TEMP',
  'TIES',
  'UNLOGGED',
  'VACUUM',
  'WITHOUT'
];

const types = [
  'BIGINT',
  'BIGSERIAL',
  'BOOLEAN',
  'BYTEA',
  'CHAR',
  'CIDR',
  'DATE',
  'DOUBLE PRECISION',
  'INET',
  'INTEGER',
  'INTERVAL',
  'JSON',
  'JSONB',
  'MACADDR',
  'MONEY',
  'NUMERIC',
  'REAL',
  'SERIAL',
  'SMALLINT',
  'TEXT',
  'TIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'TSQUERY',
  'TSVECTOR',
  'UUID',
  'VARCHAR',
  'XML'
];

const phrases = [
  'ON CONFLICT DO NOTHING',
  'ON CONFLICT DO UPDATE SET',
  'CREATE OR REPLACE VIEW',
  'CREATE MATERIALIZED VIEW',
  'REFRESH MATERIALIZED VIEW',
  'DISTINCT ON',
  'CREATE TYPE',
  'ALTER TYPE',
  'ADD VALUE',
  'CREATE PROCEDURE',
  'CREATE OR REPLACE PROCEDURE',
  'CALL'
];

const ownFunctions: SqlFunctionDef[] = [
  // ── Aggregate ──
  fn(
    'STRING_AGG',
    ['expr', 'delimiter'],
    'aggregate',
    'Concatenates values into a string with a delimiter.',
    "STRING_AGG(${1:expr}, '${2:, }')$0"
  ),
  fn('ARRAY_AGG', ['expr'], 'aggregate', 'Collects the group into an array.'),
  fn('JSON_AGG', ['expr'], 'aggregate', 'Aggregates the group into a JSON array.'),
  fn('JSONB_AGG', ['expr'], 'aggregate', 'Aggregates the group into a JSONB array.'),
  fn(
    'JSON_OBJECT_AGG',
    ['key', 'value'],
    'aggregate',
    'Aggregates key/value pairs into a JSON object.'
  ),
  fn(
    'JSONB_OBJECT_AGG',
    ['key', 'value'],
    'aggregate',
    'Aggregates key/value pairs into a JSONB object.'
  ),
  fn('BOOL_AND', ['expr'], 'aggregate', 'True when every input is true.'),
  fn('BOOL_OR', ['expr'], 'aggregate', 'True when at least one input is true.'),
  fn('EVERY', ['expr'], 'aggregate', 'True when every input is true.'),
  fn('STDDEV', ['expr'], 'aggregate', 'Sample standard deviation.'),
  fn('STDDEV_POP', ['expr'], 'aggregate', 'Population standard deviation.'),
  fn('STDDEV_SAMP', ['expr'], 'aggregate', 'Sample standard deviation.'),
  fn('VARIANCE', ['expr'], 'aggregate', 'Sample variance.'),
  fn('VAR_POP', ['expr'], 'aggregate', 'Population variance.'),
  fn('VAR_SAMP', ['expr'], 'aggregate', 'Sample variance.'),
  fn('CORR', ['y', 'x'], 'aggregate', 'Correlation coefficient.'),
  fn(
    'PERCENTILE_CONT',
    ['fraction'],
    'aggregate',
    'Continuous percentile, interpolating between values.',
    'PERCENTILE_CONT(${1:0.5}) WITHIN GROUP (ORDER BY ${2:column})$0'
  ),
  fn(
    'PERCENTILE_DISC',
    ['fraction'],
    'aggregate',
    'Discrete percentile; returns an actual input value.',
    'PERCENTILE_DISC(${1:0.5}) WITHIN GROUP (ORDER BY ${2:column})$0'
  ),
  fn(
    'MODE',
    [],
    'aggregate',
    'Most frequent input value.',
    'MODE() WITHIN GROUP (ORDER BY ${1:column})$0'
  ),

  // ── JSON / JSONB ──
  fn(
    'JSON_BUILD_OBJECT',
    ['key', 'value'],
    'json',
    'Builds a JSON object from alternating keys and values.'
  ),
  fn(
    'JSONB_BUILD_OBJECT',
    ['key', 'value'],
    'json',
    'Builds a JSONB object from alternating keys and values.'
  ),
  fn('JSON_BUILD_ARRAY', ['value'], 'json', 'Builds a JSON array from the arguments.'),
  fn('JSONB_BUILD_ARRAY', ['value'], 'json', 'Builds a JSONB array from the arguments.'),
  fn(
    'JSON_EXTRACT_PATH',
    ['from_json', 'path'],
    'json',
    'Value at the given key path. Shorthand: `#>`.'
  ),
  fn(
    'JSONB_EXTRACT_PATH',
    ['from_json', 'path'],
    'json',
    'JSONB value at the given key path. Shorthand: `#>`.'
  ),
  fn(
    'JSON_EXTRACT_PATH_TEXT',
    ['from_json', 'path'],
    'json',
    'Value at the key path, as text. Shorthand: `#>>`.'
  ),
  fn(
    'JSONB_EXTRACT_PATH_TEXT',
    ['from_json', 'path'],
    'json',
    'JSONB value at the key path, as text. Shorthand: `#>>`.'
  ),
  fn(
    'JSONB_SET',
    ['target', 'path', 'new_value'],
    'json',
    'Replaces the value at the given path.',
    "JSONB_SET(${1:target}, '{${2:key}}', ${3:new_value})$0"
  ),
  fn(
    'JSONB_INSERT',
    ['target', 'path', 'new_value'],
    'json',
    'Inserts a new value at the given path.'
  ),
  fn('JSONB_PRETTY', ['jsonb'], 'json', 'Formats JSONB with indentation.'),
  fn('JSONB_STRIP_NULLS', ['jsonb'], 'json', 'Removes object fields whose value is null.'),
  fn('JSON_ARRAY_ELEMENTS', ['json'], 'json', 'Expands a JSON array into a set of rows.'),
  fn('JSONB_ARRAY_ELEMENTS', ['jsonb'], 'json', 'Expands a JSONB array into a set of rows.'),
  fn('JSON_ARRAY_ELEMENTS_TEXT', ['json'], 'json', 'Expands a JSON array into a set of text rows.'),
  fn(
    'JSONB_ARRAY_ELEMENTS_TEXT',
    ['jsonb'],
    'json',
    'Expands a JSONB array into a set of text rows.'
  ),
  fn('JSON_ARRAY_LENGTH', ['json'], 'json', 'Number of elements in a JSON array.'),
  fn('JSONB_ARRAY_LENGTH', ['jsonb'], 'json', 'Number of elements in a JSONB array.'),
  fn('JSON_OBJECT_KEYS', ['json'], 'json', 'Set of keys in a JSON object.'),
  fn('JSONB_OBJECT_KEYS', ['jsonb'], 'json', 'Set of keys in a JSONB object.'),
  fn('JSON_TYPEOF', ['json'], 'json', "Type of the JSON value, e.g. 'object' or 'array'."),
  fn('JSONB_TYPEOF', ['jsonb'], 'json', "Type of the JSONB value, e.g. 'object' or 'array'."),
  fn(
    'JSONB_PATH_QUERY',
    ['target', 'jsonpath'],
    'json',
    'Returns all JSON items matched by a jsonpath expression.'
  ),
  fn(
    'JSONB_PATH_EXISTS',
    ['target', 'jsonpath'],
    'json',
    'Whether a jsonpath expression matches anything.'
  ),
  fn('TO_JSON', ['expr'], 'json', 'Converts a value to JSON.'),
  fn('TO_JSONB', ['expr'], 'json', 'Converts a value to JSONB.'),
  fn('ROW_TO_JSON', ['record'], 'json', 'Converts a row to a JSON object.'),

  // ── Array ──
  fn(
    'ARRAY_LENGTH',
    ['array', 'dimension'],
    'array',
    'Length of the array in the given dimension.'
  ),
  fn('ARRAY_APPEND', ['array', 'element'], 'array', 'Appends an element to the array.'),
  fn('ARRAY_PREPEND', ['element', 'array'], 'array', 'Prepends an element to the array.'),
  fn('ARRAY_CAT', ['array1', 'array2'], 'array', 'Concatenates two arrays.'),
  fn('ARRAY_REMOVE', ['array', 'element'], 'array', 'Removes every occurrence of an element.'),
  fn('ARRAY_REPLACE', ['array', 'from', 'to'], 'array', 'Replaces every occurrence of an element.'),
  fn(
    'ARRAY_POSITION',
    ['array', 'element'],
    'array',
    'Index of the first occurrence of an element.'
  ),
  fn('ARRAY_TO_STRING', ['array', 'delimiter'], 'array', 'Joins array elements into a string.'),
  fn('STRING_TO_ARRAY', ['str', 'delimiter'], 'array', 'Splits a string into an array.'),
  fn('CARDINALITY', ['array'], 'array', 'Total number of elements in the array.'),
  fn('UNNEST', ['array'], 'array', 'Expands an array into a set of rows.'),
  fn(
    'GENERATE_SERIES',
    ['start', 'stop', 'step'],
    'array',
    'Generates a series of values as rows.'
  ),

  // ── String ──
  fn('CONCAT', ['str1', 'str2'], 'string', 'Concatenates the arguments, ignoring NULLs.'),
  fn(
    'CONCAT_WS',
    ['separator', 'str1', 'str2'],
    'string',
    'Concatenates with a separator, skipping NULLs.'
  ),
  fn('SPLIT_PART', ['str', 'delimiter', 'n'], 'string', 'Nth field of a delimited string.'),
  fn('STRPOS', ['str', 'substr'], 'string', '1-based position of a substring, or 0 if absent.'),
  fn(
    'POSITION',
    ['substr', 'str'],
    'string',
    '1-based position of a substring.',
    'POSITION(${1:substr} IN ${2:str})$0'
  ),
  fn(
    'SUBSTR',
    ['str', 'start', 'count'],
    'string',
    'Extracts a substring starting at a 1-based position.'
  ),
  fn('LEFT', ['str', 'n'], 'string', 'Leftmost n characters.'),
  fn('RIGHT', ['str', 'n'], 'string', 'Rightmost n characters.'),
  fn('LPAD', ['str', 'len', 'fill'], 'string', 'Left-pads the string to the given length.'),
  fn('RPAD', ['str', 'len', 'fill'], 'string', 'Right-pads the string to the given length.'),
  fn('REPEAT', ['str', 'n'], 'string', 'Repeats the string n times.'),
  fn('REVERSE', ['str'], 'string', 'Reverses the characters in the string.'),
  fn('INITCAP', ['str'], 'string', 'Capitalises the first letter of each word.'),
  fn('BTRIM', ['str', 'characters'], 'string', 'Trims the given characters from both ends.'),
  fn('TRANSLATE', ['str', 'from', 'to'], 'string', 'Replaces characters one-for-one.'),
  fn(
    'OVERLAY',
    ['str', 'replacement', 'start'],
    'string',
    'Replaces a substring by position.',
    'OVERLAY(${1:str} PLACING ${2:replacement} FROM ${3:start})$0'
  ),
  fn(
    'FORMAT',
    ['formatstr', 'args'],
    'string',
    'Formats arguments using %s, %I and %L placeholders.'
  ),
  fn('LENGTH', ['str'], 'string', 'Length in characters.'),
  fn('CHAR_LENGTH', ['str'], 'string', 'Length in characters.'),
  fn('OCTET_LENGTH', ['str'], 'string', 'Length in bytes.'),
  fn('ASCII', ['str'], 'string', 'Numeric code of the first character.'),
  fn('CHR', ['code'], 'string', 'Character with the given code.'),
  fn('STARTS_WITH', ['str', 'prefix'], 'string', 'Whether the string begins with the prefix.'),
  fn('QUOTE_IDENT', ['str'], 'string', 'Quotes a string as an SQL identifier.'),
  fn('QUOTE_LITERAL', ['str'], 'string', 'Quotes a string as an SQL literal.'),
  fn(
    'ENCODE',
    ['bytea', 'format'],
    'string',
    "Encodes binary data as text, e.g. 'base64' or 'hex'."
  ),
  fn('DECODE', ['str', 'format'], 'string', 'Decodes text back into binary data.'),
  fn(
    'REGEXP_REPLACE',
    ['str', 'pattern', 'replacement', 'flags'],
    'string',
    'Replaces regular-expression matches.'
  ),
  fn(
    'REGEXP_MATCH',
    ['str', 'pattern'],
    'string',
    'First regular-expression match, as a text array.'
  ),
  fn(
    'REGEXP_MATCHES',
    ['str', 'pattern', 'flags'],
    'string',
    'Regular-expression matches, as a set of text arrays.'
  ),
  fn(
    'REGEXP_SPLIT_TO_ARRAY',
    ['str', 'pattern'],
    'string',
    'Splits a string on a regular expression into an array.'
  ),
  fn(
    'REGEXP_SPLIT_TO_TABLE',
    ['str', 'pattern'],
    'string',
    'Splits a string on a regular expression into rows.'
  ),
  fn(
    'REGEXP_LIKE',
    ['str', 'pattern'],
    'string',
    'Whether the string matches the regular expression.'
  ),
  fn('REGEXP_COUNT', ['str', 'pattern'], 'string', 'Number of regular-expression matches.'),
  fn(
    'TO_CHAR',
    ['expr', 'format'],
    'conversion',
    'Formats a value as text using a format string.',
    "TO_CHAR(${1:expr}, '${2:YYYY-MM-DD}')$0"
  ),
  fn(
    'TO_NUMBER',
    ['str', 'format'],
    'conversion',
    'Parses text into a numeric using a format string.'
  ),
  fn('TO_DATE', ['str', 'format'], 'conversion', 'Parses text into a date using a format string.'),
  fn(
    'TO_TIMESTAMP',
    ['str', 'format'],
    'conversion',
    'Parses text into a timestamp, or converts a Unix epoch.'
  ),

  // ── Date & time ──
  fn('NOW', [], 'datetime', 'Current transaction start time, with time zone.'),
  fn('CURRENT_DATE', [], 'datetime', 'Current date.'),
  fn('CURRENT_TIME', [], 'datetime', 'Current time, with time zone.'),
  fn('CURRENT_TIMESTAMP', [], 'datetime', 'Current transaction start time, with time zone.'),
  fn('LOCALTIMESTAMP', [], 'datetime', 'Current transaction start time, without time zone.'),
  fn('CLOCK_TIMESTAMP', [], 'datetime', 'Actual wall-clock time, advancing within a statement.'),
  fn('STATEMENT_TIMESTAMP', [], 'datetime', 'Time the current statement started.'),
  fn('AGE', ['timestamp1', 'timestamp2'], 'datetime', 'Interval between two timestamps.'),
  fn(
    'DATE_PART',
    ['field', 'source'],
    'datetime',
    'Extracts a component from a date or interval.',
    "DATE_PART('${1:year}', ${2:source})$0"
  ),
  fn(
    'DATE_TRUNC',
    ['field', 'source'],
    'datetime',
    'Truncates a timestamp to the given precision.',
    "DATE_TRUNC('${1:day}', ${2:source})$0"
  ),
  fn(
    'DATE_BIN',
    ['stride', 'source', 'origin'],
    'datetime',
    'Bins a timestamp into fixed-width intervals.'
  ),
  fn(
    'EXTRACT',
    ['field', 'source'],
    'datetime',
    'Extracts a component from a date or interval.',
    'EXTRACT(${1:YEAR} FROM ${2:source})$0'
  ),
  fn('MAKE_DATE', ['year', 'month', 'day'], 'datetime', 'Builds a date from its components.'),
  fn(
    'MAKE_TIMESTAMP',
    ['year', 'month', 'day', 'hour', 'min', 'sec'],
    'datetime',
    'Builds a timestamp from its components.'
  ),
  fn(
    'JUSTIFY_DAYS',
    ['interval'],
    'datetime',
    'Normalises an interval so 30-day periods become months.'
  ),

  // ── Numeric ──
  fn('CEIL', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('CEILING', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('FLOOR', ['num'], 'numeric', 'Largest integer not greater than the argument.'),
  fn('MOD', ['n', 'm'], 'numeric', 'Remainder of n divided by m.'),
  fn('DIV', ['n', 'm'], 'numeric', 'Integer quotient of n divided by m.'),
  fn('POWER', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('SQRT', ['num'], 'numeric', 'Square root.'),
  fn('CBRT', ['num'], 'numeric', 'Cube root.'),
  fn('EXP', ['num'], 'numeric', 'e raised to the given power.'),
  fn('LN', ['num'], 'numeric', 'Natural logarithm.'),
  fn('LOG', ['num'], 'numeric', 'Base-10 logarithm, or logarithm to a given base.'),
  fn('RANDOM', [], 'numeric', 'Random value between 0 and 1.'),
  fn('SIGN', ['num'], 'numeric', 'Sign of the argument: -1, 0 or 1.'),
  fn('TRUNC', ['num', 'decimals'], 'numeric', 'Truncates toward zero.'),
  fn(
    'WIDTH_BUCKET',
    ['operand', 'low', 'high', 'count'],
    'numeric',
    'Bucket index for a value in an equal-width histogram.'
  ),
  fn('GREATEST', ['val1', 'val2'], 'numeric', 'Largest of the arguments.'),
  fn('LEAST', ['val1', 'val2'], 'numeric', 'Smallest of the arguments.'),
  fn('PI', [], 'numeric', 'The constant pi.'),
  fn('DEGREES', ['radians'], 'numeric', 'Converts radians to degrees.'),
  fn('RADIANS', ['degrees'], 'numeric', 'Converts degrees to radians.'),

  // ── System ──
  fn('GEN_RANDOM_UUID', [], 'system', 'Generates a version 4 UUID. Built in from PostgreSQL 13.'),
  fn(
    'UUID_GENERATE_V4',
    [],
    'system',
    'Generates a version 4 UUID. Requires the uuid-ossp extension.'
  ),
  fn('MD5', ['str'], 'system', 'MD5 hash as a hexadecimal string.'),
  fn('CURRENT_USER', [], 'system', 'Current execution user.'),
  fn('SESSION_USER', [], 'system', 'User that opened the session.'),
  fn('CURRENT_DATABASE', [], 'system', 'Name of the current database.'),
  fn('CURRENT_SCHEMA', [], 'system', 'Name of the current schema.'),
  fn('VERSION', [], 'system', 'Server version string.'),
  fn('PG_TYPEOF', ['expr'], 'system', 'Data type name of the expression.'),
  fn('PG_BACKEND_PID', [], 'system', 'Process id of the backend serving this session.'),
  fn('PG_SIZE_PRETTY', ['bytes'], 'system', 'Formats a byte count as a human-readable string.'),
  fn(
    'PG_RELATION_SIZE',
    ['relation'],
    'system',
    'On-disk size of a table, excluding indexes and TOAST.'
  ),
  fn(
    'PG_TOTAL_RELATION_SIZE',
    ['relation'],
    'system',
    'Total on-disk size of a table, including indexes and TOAST.'
  ),
  fn('NEXTVAL', ['sequence'], 'system', 'Advances a sequence and returns the new value.'),
  fn(
    'CURRVAL',
    ['sequence'],
    'system',
    'Most recent value obtained from a sequence in this session.'
  ),
  fn('SETVAL', ['sequence', 'value'], 'system', 'Sets a sequence to the given value.'),
  fn('LASTVAL', [], 'system', 'Most recent value returned by nextval in this session.')
];

export const postgresKeywordCatalog: DialectKeywordCatalog = {
  dialect: 'postgresql',
  keywords,
  types,
  phrases,
  functions: [...ANSI_AGGREGATES, ...ANSI_WINDOW, ...ANSI_SCALAR, ...ownFunctions]
};
