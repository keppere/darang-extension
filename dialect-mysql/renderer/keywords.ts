// ──────────────────────────────────────────────
// keywords.ts — MySQL / MariaDB keyword, type and function catalog.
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
  'AUTO_INCREMENT',
  'CHANGE',
  'CHARACTER',
  'DELAYED',
  'DUPLICATE',
  'ENGINE',
  'ENCLOSED',
  'FORCE',
  'FULLTEXT',
  'HIGH_PRIORITY',
  'IGNORE',
  'INFILE',
  'LOCK',
  'LOW_PRIORITY',
  'MODIFY',
  'OFFSET',
  'OPTIMIZE',
  'OUTFILE',
  'REPLACE',
  'SEPARATOR',
  'SPATIAL',
  'STRAIGHT_JOIN',
  'UNLOCK',
  'UNSIGNED',
  'ZEROFILL'
];

const types = [
  'BIGINT',
  'BINARY',
  'BIT',
  'BLOB',
  'BOOLEAN',
  'CHAR',
  'DATE',
  'DATETIME',
  'DECIMAL',
  'DOUBLE',
  'ENUM',
  'FLOAT',
  'GEOMETRY',
  'INT',
  'INTEGER',
  'JSON',
  'LONGBLOB',
  'LONGTEXT',
  'MEDIUMINT',
  'MEDIUMTEXT',
  'SET',
  'SMALLINT',
  'TEXT',
  'TIME',
  'TIMESTAMP',
  'TINYINT',
  'TINYTEXT',
  'VARBINARY',
  'VARCHAR',
  'YEAR'
];

const phrases = [
  'ON DUPLICATE KEY UPDATE',
  'INSERT IGNORE INTO',
  'CREATE TEMPORARY TABLE',
  'CREATE OR REPLACE VIEW'
];

const ownFunctions: SqlFunctionDef[] = [
  // ── Aggregate ──
  fn(
    'GROUP_CONCAT',
    ['expr'],
    'aggregate',
    'Concatenates values from the group into one string.',
    "GROUP_CONCAT(${1:expr} SEPARATOR '${2:,}')$0"
  ),
  fn('JSON_ARRAYAGG', ['expr'], 'aggregate', 'Aggregates the group into a JSON array.'),
  fn(
    'JSON_OBJECTAGG',
    ['key', 'value'],
    'aggregate',
    'Aggregates key/value pairs into a JSON object.'
  ),
  fn('BIT_AND', ['expr'], 'aggregate', 'Bitwise AND across the group.'),
  fn('BIT_OR', ['expr'], 'aggregate', 'Bitwise OR across the group.'),
  fn('BIT_XOR', ['expr'], 'aggregate', 'Bitwise XOR across the group.'),
  fn('STDDEV', ['expr'], 'aggregate', 'Population standard deviation.'),
  fn('STDDEV_POP', ['expr'], 'aggregate', 'Population standard deviation.'),
  fn('STDDEV_SAMP', ['expr'], 'aggregate', 'Sample standard deviation.'),
  fn('VARIANCE', ['expr'], 'aggregate', 'Population variance.'),
  fn('VAR_POP', ['expr'], 'aggregate', 'Population variance.'),
  fn('VAR_SAMP', ['expr'], 'aggregate', 'Sample variance.'),
  fn(
    'ANY_VALUE',
    ['expr'],
    'aggregate',
    'Arbitrary value from the group; suppresses ONLY_FULL_GROUP_BY errors.'
  ),

  // ── JSON ──
  fn(
    'JSON_EXTRACT',
    ['json_doc', 'path'],
    'json',
    'Extracts data from a JSON document at the given path. Shorthand: `->`.',
    "JSON_EXTRACT(${1:json_doc}, '${2:$.key}')$0"
  ),
  fn(
    'JSON_UNQUOTE',
    ['json_val'],
    'json',
    'Removes the surrounding quotes from a JSON string value. Shorthand: `->>`.'
  ),
  fn('JSON_OBJECT', ['key', 'value'], 'json', 'Builds a JSON object from key/value pairs.'),
  fn('JSON_ARRAY', ['value'], 'json', 'Builds a JSON array from the arguments.'),
  fn(
    'JSON_CONTAINS',
    ['target', 'candidate', 'path'],
    'json',
    'Whether the target document contains the candidate.'
  ),
  fn(
    'JSON_CONTAINS_PATH',
    ['json_doc', 'one_or_all', 'path'],
    'json',
    'Whether the document contains data at the given path(s).'
  ),
  fn('JSON_KEYS', ['json_doc', 'path'], 'json', 'Top-level keys of a JSON object, as an array.'),
  fn('JSON_LENGTH', ['json_doc', 'path'], 'json', 'Number of elements in a JSON array or object.'),
  fn('JSON_DEPTH', ['json_doc'], 'json', 'Maximum nesting depth of the document.'),
  fn('JSON_TYPE', ['json_val'], 'json', 'Type name of the JSON value, e.g. OBJECT or ARRAY.'),
  fn('JSON_VALID', ['val'], 'json', 'Whether the value is valid JSON.'),
  fn('JSON_QUOTE', ['str'], 'json', 'Quotes a string as a JSON value.'),
  fn(
    'JSON_SET',
    ['json_doc', 'path', 'val'],
    'json',
    'Inserts or updates data at the given path.',
    "JSON_SET(${1:json_doc}, '${2:$.key}', ${3:val})$0"
  ),
  fn(
    'JSON_INSERT',
    ['json_doc', 'path', 'val'],
    'json',
    'Inserts data only where the path does not already exist.'
  ),
  fn(
    'JSON_REPLACE',
    ['json_doc', 'path', 'val'],
    'json',
    'Replaces data only where the path already exists.'
  ),
  fn('JSON_REMOVE', ['json_doc', 'path'], 'json', 'Removes data at the given path.'),
  fn(
    'JSON_MERGE_PATCH',
    ['doc1', 'doc2'],
    'json',
    'RFC 7396 merge; later members replace earlier ones.'
  ),
  fn(
    'JSON_MERGE_PRESERVE',
    ['doc1', 'doc2'],
    'json',
    'Merges documents, preserving duplicate keys as arrays.'
  ),
  fn(
    'JSON_SEARCH',
    ['json_doc', 'one_or_all', 'search_str'],
    'json',
    'Path to the given string within the document.'
  ),
  fn(
    'JSON_OVERLAPS',
    ['doc1', 'doc2'],
    'json',
    'Whether two documents have any key/value or array element in common.'
  ),
  fn('JSON_PRETTY', ['json_doc'], 'json', 'Formats the document with indentation.'),
  fn(
    'JSON_TABLE',
    ['expr', 'path'],
    'json',
    'Expands JSON into a relational table in the FROM clause.'
  ),

  // ── String ──
  fn(
    'CONCAT',
    ['str1', 'str2'],
    'string',
    'Concatenates the arguments. Returns NULL if any argument is NULL.'
  ),
  fn(
    'CONCAT_WS',
    ['separator', 'str1', 'str2'],
    'string',
    'Concatenates with a separator, skipping NULLs.'
  ),
  fn(
    'SUBSTRING_INDEX',
    ['str', 'delim', 'count'],
    'string',
    'Substring before the nth occurrence of a delimiter.'
  ),
  fn(
    'LOCATE',
    ['substr', 'str', 'pos'],
    'string',
    '1-based position of a substring, or 0 if absent.'
  ),
  fn(
    'INSTR',
    ['str', 'substr'],
    'string',
    '1-based position of the first occurrence of a substring.'
  ),
  fn('LEFT', ['str', 'len'], 'string', 'Leftmost len characters.'),
  fn('RIGHT', ['str', 'len'], 'string', 'Rightmost len characters.'),
  fn('LPAD', ['str', 'len', 'pad'], 'string', 'Left-pads the string to the given length.'),
  fn('RPAD', ['str', 'len', 'pad'], 'string', 'Right-pads the string to the given length.'),
  fn('REPEAT', ['str', 'count'], 'string', 'Repeats the string count times.'),
  fn('REVERSE', ['str'], 'string', 'Reverses the characters in the string.'),
  fn('LENGTH', ['str'], 'string', 'Length in bytes.'),
  fn('CHAR_LENGTH', ['str'], 'string', 'Length in characters.'),
  fn(
    'FIELD',
    ['needle', 'str1', 'str2'],
    'string',
    'Index of the first argument within the remaining ones.'
  ),
  fn(
    'FIND_IN_SET',
    ['needle', 'set'],
    'string',
    'Position of a string within a comma-separated list.'
  ),
  fn(
    'FORMAT',
    ['num', 'decimals'],
    'string',
    "Formats a number with thousands separators, e.g. '1,234.56'."
  ),
  fn('SPACE', ['n'], 'string', 'String of n spaces.'),
  fn('HEX', ['val'], 'string', 'Hexadecimal representation.'),
  fn('UNHEX', ['str'], 'string', 'Decodes a hexadecimal string to binary.'),
  fn('TO_BASE64', ['str'], 'string', 'Base64-encodes the value.'),
  fn('FROM_BASE64', ['str'], 'string', 'Decodes a base64 string.'),
  fn('QUOTE', ['str'], 'string', 'Escapes and quotes a string for use in SQL.'),
  fn('SOUNDEX', ['str'], 'string', 'Soundex phonetic key for the string.'),
  fn('ELT', ['n', 'str1', 'str2'], 'string', 'Nth argument from the list.'),
  fn(
    'REGEXP_LIKE',
    ['expr', 'pattern'],
    'string',
    'Whether the expression matches the regular expression.'
  ),
  fn(
    'REGEXP_REPLACE',
    ['expr', 'pattern', 'replace'],
    'string',
    'Replaces regular-expression matches.'
  ),
  fn(
    'REGEXP_SUBSTR',
    ['expr', 'pattern'],
    'string',
    'First substring matching the regular expression.'
  ),
  fn(
    'REGEXP_INSTR',
    ['expr', 'pattern'],
    'string',
    'Position of the first regular-expression match.'
  ),

  // ── Date & time ──
  fn('NOW', [], 'datetime', 'Current date and time at statement start.'),
  fn('SYSDATE', [], 'datetime', 'Current date and time at the moment of evaluation.'),
  fn('CURDATE', [], 'datetime', 'Current date.'),
  fn('CURTIME', [], 'datetime', 'Current time.'),
  fn('CURRENT_TIMESTAMP', [], 'datetime', 'Current date and time.'),
  fn('DATE', ['expr'], 'datetime', 'Date part of a date/datetime expression.'),
  fn('TIME', ['expr'], 'datetime', 'Time part of a date/datetime expression.'),
  fn('YEAR', ['date'], 'datetime', 'Year component.'),
  fn('MONTH', ['date'], 'datetime', 'Month component, 1-12.'),
  fn('DAY', ['date'], 'datetime', 'Day of the month, 1-31.'),
  fn('HOUR', ['time'], 'datetime', 'Hour component.'),
  fn('MINUTE', ['time'], 'datetime', 'Minute component.'),
  fn('SECOND', ['time'], 'datetime', 'Second component.'),
  fn('QUARTER', ['date'], 'datetime', 'Quarter of the year, 1-4.'),
  fn('WEEK', ['date', 'mode'], 'datetime', 'Week number of the year.'),
  fn('WEEKDAY', ['date'], 'datetime', 'Weekday index, 0 = Monday.'),
  fn('DAYOFWEEK', ['date'], 'datetime', 'Weekday index, 1 = Sunday.'),
  fn('DAYOFMONTH', ['date'], 'datetime', 'Day of the month, 1-31.'),
  fn('DAYOFYEAR', ['date'], 'datetime', 'Day of the year, 1-366.'),
  fn('DAYNAME', ['date'], 'datetime', 'Name of the weekday.'),
  fn('MONTHNAME', ['date'], 'datetime', 'Name of the month.'),
  fn('LAST_DAY', ['date'], 'datetime', 'Last day of the month for the given date.'),
  fn(
    'DATE_FORMAT',
    ['date', 'format'],
    'datetime',
    'Formats a date using a format string.',
    "DATE_FORMAT(${1:date}, '${2:%Y-%m-%d}')$0"
  ),
  fn(
    'STR_TO_DATE',
    ['str', 'format'],
    'datetime',
    'Parses a string into a date using a format string.'
  ),
  fn(
    'DATE_ADD',
    ['date', 'interval'],
    'datetime',
    'Adds an interval to a date.',
    'DATE_ADD(${1:date}, INTERVAL ${2:1} ${3:DAY})$0'
  ),
  fn(
    'DATE_SUB',
    ['date', 'interval'],
    'datetime',
    'Subtracts an interval from a date.',
    'DATE_SUB(${1:date}, INTERVAL ${2:1} ${3:DAY})$0'
  ),
  fn('ADDDATE', ['date', 'days'], 'datetime', 'Adds days (or an interval) to a date.'),
  fn('SUBDATE', ['date', 'days'], 'datetime', 'Subtracts days (or an interval) from a date.'),
  fn('DATEDIFF', ['date1', 'date2'], 'datetime', 'Days between two dates.'),
  fn('TIMEDIFF', ['time1', 'time2'], 'datetime', 'Difference between two times, as a time value.'),
  fn(
    'TIMESTAMPDIFF',
    ['unit', 'start', 'end'],
    'datetime',
    'Difference between two datetimes in the given unit.',
    'TIMESTAMPDIFF(${1:DAY}, ${2:start}, ${3:end})$0'
  ),
  fn(
    'TIMESTAMPADD',
    ['unit', 'interval', 'datetime'],
    'datetime',
    'Adds an interval in the given unit.'
  ),
  fn('UNIX_TIMESTAMP', ['date'], 'datetime', 'Seconds since the Unix epoch.'),
  fn(
    'FROM_UNIXTIME',
    ['seconds', 'format'],
    'datetime',
    'Converts a Unix timestamp to a datetime.'
  ),
  fn(
    'CONVERT_TZ',
    ['dt', 'from_tz', 'to_tz'],
    'datetime',
    'Converts a datetime between time zones.'
  ),
  fn('MAKEDATE', ['year', 'dayofyear'], 'datetime', 'Builds a date from a year and day-of-year.'),
  fn(
    'EXTRACT',
    ['unit', 'date'],
    'datetime',
    'Extracts a component from a date.',
    'EXTRACT(${1:YEAR} FROM ${2:date})$0'
  ),

  // ── Numeric ──
  fn('CEIL', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('CEILING', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('FLOOR', ['num'], 'numeric', 'Largest integer not greater than the argument.'),
  fn('MOD', ['n', 'm'], 'numeric', 'Remainder of n divided by m.'),
  fn('POW', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('POWER', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('SQRT', ['num'], 'numeric', 'Square root.'),
  fn('EXP', ['num'], 'numeric', 'e raised to the given power.'),
  fn('LOG', ['num'], 'numeric', 'Natural logarithm, or logarithm to a given base.'),
  fn('LOG2', ['num'], 'numeric', 'Base-2 logarithm.'),
  fn('LOG10', ['num'], 'numeric', 'Base-10 logarithm.'),
  fn('RAND', ['seed'], 'numeric', 'Random float between 0 and 1.'),
  fn('SIGN', ['num'], 'numeric', 'Sign of the argument: -1, 0 or 1.'),
  fn(
    'TRUNCATE',
    ['num', 'decimals'],
    'numeric',
    'Truncates to the given number of decimal places.'
  ),
  fn('PI', [], 'numeric', 'The constant pi.'),
  fn('GREATEST', ['val1', 'val2'], 'numeric', 'Largest of the arguments.'),
  fn('LEAST', ['val1', 'val2'], 'numeric', 'Smallest of the arguments.'),
  fn('DEGREES', ['radians'], 'numeric', 'Converts radians to degrees.'),
  fn('RADIANS', ['degrees'], 'numeric', 'Converts degrees to radians.'),

  // ── Conditional & system ──
  fn(
    'IF',
    ['condition', 'then', 'else'],
    'conditional',
    'Returns then when the condition is true, otherwise else.'
  ),
  fn('IFNULL', ['expr', 'fallback'], 'conditional', 'Returns the fallback when expr is NULL.'),
  fn('ISNULL', ['expr'], 'conditional', 'Whether the expression is NULL.'),
  fn(
    'CONVERT',
    ['expr', 'type'],
    'conversion',
    'Converts a value to the given type or character set.'
  ),
  fn('UUID', [], 'system', 'Generates a version 1 UUID string.'),
  fn(
    'UUID_TO_BIN',
    ['uuid', 'swap_flag'],
    'system',
    'Converts a UUID string to its 16-byte binary form.'
  ),
  fn(
    'BIN_TO_UUID',
    ['binary', 'swap_flag'],
    'system',
    'Converts a 16-byte binary UUID back to string form.'
  ),
  fn('MD5', ['str'], 'system', 'MD5 hash as a hexadecimal string.'),
  fn('SHA1', ['str'], 'system', 'SHA-1 hash as a hexadecimal string.'),
  fn('SHA2', ['str', 'length'], 'system', 'SHA-2 hash; length is 224, 256, 384 or 512.'),
  fn('CRC32', ['str'], 'system', 'CRC32 checksum.'),
  fn('DATABASE', [], 'system', 'Name of the current database.'),
  fn('USER', [], 'system', 'Current MySQL user and host.'),
  fn('CURRENT_USER', [], 'system', 'Account used to authenticate the current session.'),
  fn('VERSION', [], 'system', 'Server version string.'),
  fn('CONNECTION_ID', [], 'system', 'Connection id of the current session.'),
  fn('LAST_INSERT_ID', [], 'system', 'AUTO_INCREMENT value generated by the last INSERT.'),
  fn('ROW_COUNT', [], 'system', 'Rows affected by the previous statement.'),
  fn('INET_ATON', ['ip'], 'system', 'Converts a dotted-quad IPv4 address to an integer.'),
  fn('INET_NTOA', ['num'], 'system', 'Converts an integer back to a dotted-quad IPv4 address.')
];

export const mysqlKeywordCatalog: DialectKeywordCatalog = {
  dialect: 'mysql',
  keywords,
  types,
  phrases,
  functions: [...ANSI_AGGREGATES, ...ANSI_WINDOW, ...ANSI_SCALAR, ...ownFunctions]
};
