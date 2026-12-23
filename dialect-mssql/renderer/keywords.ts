// ──────────────────────────────────────────────
// keywords.ts — SQL Server keyword, type and function catalog.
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
  'APPLY',
  'CLUSTERED',
  'CROSS APPLY',
  'EXEC',
  'EXECUTE',
  'GO',
  'IDENTITY',
  'INCLUDE',
  'MERGE',
  'NEXT',
  'NOCHECK',
  'NOLOCK',
  'NONCLUSTERED',
  'OFFSET',
  'OUTER APPLY',
  'OUTPUT',
  'PERCENT',
  'PIVOT',
  'READPAST',
  'ROWGUIDCOL',
  'SCHEMABINDING',
  'TOP',
  'TRY',
  'UNPIVOT',
  'WITHIN GROUP'
];

const types = [
  'BIGINT',
  'BIT',
  'CHAR',
  'DATE',
  'DATETIME',
  'DATETIME2',
  'DATETIMEOFFSET',
  'DECIMAL',
  'FLOAT',
  'IMAGE',
  'INT',
  'JSON',
  'MONEY',
  'NCHAR',
  'NTEXT',
  'NUMERIC',
  'NVARCHAR',
  'REAL',
  'SMALLDATETIME',
  'SMALLINT',
  'SMALLMONEY',
  'SQL_VARIANT',
  'TEXT',
  'TIME',
  'TINYINT',
  'UNIQUEIDENTIFIER',
  'VARBINARY',
  'VARCHAR',
  'VECTOR',
  'XML'
];

const phrases = [
  'CROSS APPLY',
  'OUTER APPLY',
  'FETCH NEXT',
  'OFFSET ROWS',
  'WITH (NOLOCK)',
  'WITH SCHEMABINDING',
  'WITH CHECK OPTION',
  'CREATE OR ALTER VIEW',
  'CREATE OR ALTER PROCEDURE',
  'CREATE OR ALTER FUNCTION',
  'CREATE OR ALTER TRIGGER',
  'IS DISTINCT FROM',
  'IS NOT DISTINCT FROM',
  'OPTION (RECOMPILE)'
];

const ownFunctions: SqlFunctionDef[] = [
  // ── Aggregate ──
  fn('COUNT_BIG', ['expr'], 'aggregate', 'Like COUNT, but returns bigint.'),
  fn(
    'STRING_AGG',
    ['expr', 'separator'],
    'aggregate',
    'Concatenates values with a separator.',
    "STRING_AGG(${1:expr}, '${2:, }')$0"
  ),
  fn('STDEV', ['expr'], 'aggregate', 'Sample standard deviation.'),
  fn('STDEVP', ['expr'], 'aggregate', 'Population standard deviation.'),
  fn('VAR', ['expr'], 'aggregate', 'Sample variance.'),
  fn('VARP', ['expr'], 'aggregate', 'Population variance.'),
  fn(
    'GROUPING',
    ['column'],
    'aggregate',
    'Whether a column is aggregated in a ROLLUP or CUBE row.'
  ),
  fn('GROUPING_ID', ['column'], 'aggregate', 'Bitmap identifying the grouping level of the row.'),
  fn(
    'APPROX_COUNT_DISTINCT',
    ['expr'],
    'aggregate',
    'Approximate distinct count, cheaper than COUNT(DISTINCT).'
  ),
  fn(
    'PERCENTILE_CONT',
    ['fraction'],
    'aggregate',
    'Continuous percentile, interpolating between values.',
    'PERCENTILE_CONT(${1:0.5}) WITHIN GROUP (ORDER BY ${2:column}) OVER ()$0'
  ),
  fn(
    'PERCENTILE_DISC',
    ['fraction'],
    'aggregate',
    'Discrete percentile; returns an actual input value.',
    'PERCENTILE_DISC(${1:0.5}) WITHIN GROUP (ORDER BY ${2:column}) OVER ()$0'
  ),

  // ── JSON ──
  fn(
    'JSON_VALUE',
    ['expr', 'path'],
    'json',
    'Extracts a scalar value from JSON text.',
    "JSON_VALUE(${1:expr}, '${2:$.key}')$0"
  ),
  fn(
    'JSON_QUERY',
    ['expr', 'path'],
    'json',
    'Extracts an object or array from JSON text.',
    "JSON_QUERY(${1:expr}, '${2:$.key}')$0"
  ),
  fn(
    'JSON_MODIFY',
    ['expr', 'path', 'newValue'],
    'json',
    'Updates a value in JSON text and returns the new document.'
  ),
  fn('JSON_PATH_EXISTS', ['expr', 'path'], 'json', 'Whether a JSON path exists in the document.'),
  fn('ISJSON', ['expr'], 'json', 'Whether the string contains valid JSON.'),
  fn('JSON_OBJECT', ['key', 'value'], 'json', 'Builds a JSON object. SQL Server 2022+.'),
  fn('JSON_ARRAY', ['value'], 'json', 'Builds a JSON array. SQL Server 2022+.'),
  fn(
    'OPENJSON',
    ['expr', 'path'],
    'json',
    'Table-valued function expanding JSON into rows and columns.'
  ),

  // ── String ──
  fn('LEN', ['str'], 'string', 'Characters in the string, excluding trailing spaces.'),
  fn('DATALENGTH', ['expr'], 'string', 'Bytes used to store the expression.'),
  fn(
    'CONCAT',
    ['str1', 'str2'],
    'string',
    'Concatenates the arguments, treating NULL as an empty string.'
  ),
  fn(
    'CONCAT_WS',
    ['separator', 'str1', 'str2'],
    'string',
    'Concatenates with a separator, skipping NULLs.'
  ),
  fn(
    'CHARINDEX',
    ['substr', 'str', 'start'],
    'string',
    '1-based position of a substring, or 0 if absent.'
  ),
  fn(
    'PATINDEX',
    ['pattern', 'str'],
    'string',
    'Position of the first match of a LIKE-style pattern.'
  ),
  fn('LEFT', ['str', 'n'], 'string', 'Leftmost n characters.'),
  fn('RIGHT', ['str', 'n'], 'string', 'Rightmost n characters.'),
  fn('REPLICATE', ['str', 'n'], 'string', 'Repeats the string n times.'),
  fn('REVERSE', ['str'], 'string', 'Reverses the characters in the string.'),
  fn(
    'STUFF',
    ['str', 'start', 'length', 'replacement'],
    'string',
    'Deletes a run of characters and inserts a replacement.'
  ),
  fn('SPACE', ['n'], 'string', 'String of n spaces.'),
  fn('STR', ['num', 'length', 'decimals'], 'string', 'Converts a number to a fixed-width string.'),
  fn(
    'FORMAT',
    ['value', 'format'],
    'string',
    'Formats a value using a .NET format string.',
    "FORMAT(${1:value}, '${2:yyyy-MM-dd}')$0"
  ),
  fn(
    'QUOTENAME',
    ['str', 'quote_char'],
    'string',
    'Wraps a string in delimiters so it is a valid identifier.'
  ),
  fn(
    'STRING_SPLIT',
    ['str', 'separator'],
    'string',
    'Table-valued function splitting a string into rows.'
  ),
  fn('TRANSLATE', ['str', 'from', 'to'], 'string', 'Replaces characters one-for-one.'),
  fn('ASCII', ['str'], 'string', 'Numeric code of the first character.'),
  fn('CHAR', ['code'], 'string', 'Character with the given ASCII code.'),
  fn('NCHAR', ['code'], 'string', 'Unicode character with the given code point.'),
  fn('UNICODE', ['str'], 'string', 'Unicode code point of the first character.'),
  fn('SOUNDEX', ['str'], 'string', 'Soundex phonetic key for the string.'),
  fn('DIFFERENCE', ['str1', 'str2'], 'string', 'Similarity of two Soundex values, from 0 to 4.'),
  fn(
    'REGEXP_LIKE',
    ['expr', 'pattern', 'match_parameter'],
    'string',
    'Evaluates whether a string matches a regular expression. SQL Server 2025+.'
  ),
  fn(
    'REGEXP_COUNT',
    ['expr', 'pattern', 'start_position', 'match_parameter'],
    'string',
    'Returns the number of times a regular expression pattern occurs. SQL Server 2025+.'
  ),
  fn(
    'REGEXP_INSTR',
    ['expr', 'pattern', 'start_position', 'occurrence', 'return_option', 'match_parameter'],
    'string',
    'Returns the starting or ending position of a matched regular expression pattern. SQL Server 2025+.'
  ),
  fn(
    'REGEXP_REPLACE',
    ['expr', 'pattern', 'replacement', 'start_position', 'occurrence', 'match_parameter'],
    'string',
    'Searches for a regular expression pattern and replaces it. SQL Server 2025+.'
  ),
  fn(
    'REGEXP_SUBSTR',
    ['expr', 'pattern', 'start_position', 'occurrence', 'match_parameter', 'subexpression'],
    'string',
    'Extracts a substring that matches a regular expression pattern. SQL Server 2025+.'
  ),

  // ── Date & time ──
  fn('GETDATE', [], 'datetime', 'Current database system date and time.'),
  fn('GETUTCDATE', [], 'datetime', 'Current UTC date and time.'),
  fn('SYSDATETIME', [], 'datetime', 'Current date and time, at datetime2 precision.'),
  fn('SYSUTCDATETIME', [], 'datetime', 'Current UTC date and time, at datetime2 precision.'),
  fn('SYSDATETIMEOFFSET', [], 'datetime', 'Current date and time including the time-zone offset.'),
  fn(
    'DATEPART',
    ['datepart', 'date'],
    'datetime',
    'Integer component of a date, e.g. year or weekday.',
    'DATEPART(${1:year}, ${2:date})$0'
  ),
  fn(
    'DATENAME',
    ['datepart', 'date'],
    'datetime',
    'Text name of a date component, e.g. the month name.'
  ),
  fn(
    'DATEADD',
    ['datepart', 'number', 'date'],
    'datetime',
    'Adds an interval to a date.',
    'DATEADD(${1:day}, ${2:1}, ${3:date})$0'
  ),
  fn(
    'DATEDIFF',
    ['datepart', 'start', 'end'],
    'datetime',
    'Boundaries crossed between two dates in the given unit.',
    'DATEDIFF(${1:day}, ${2:start}, ${3:end})$0'
  ),
  fn(
    'DATEDIFF_BIG',
    ['datepart', 'start', 'end'],
    'datetime',
    'Like DATEDIFF, but returns bigint.'
  ),
  fn('DATEFROMPARTS', ['year', 'month', 'day'], 'datetime', 'Builds a date from its components.'),
  fn(
    'DATETIMEFROMPARTS',
    ['year', 'month', 'day', 'hour', 'minute', 'seconds', 'ms'],
    'datetime',
    'Builds a datetime from its components.'
  ),
  fn('EOMONTH', ['date', 'months_to_add'], 'datetime', 'Last day of the month for the given date.'),
  fn('DAY', ['date'], 'datetime', 'Day of the month, 1-31.'),
  fn('MONTH', ['date'], 'datetime', 'Month component, 1-12.'),
  fn('YEAR', ['date'], 'datetime', 'Year component.'),
  fn('ISDATE', ['expr'], 'datetime', 'Whether the expression is a valid date.'),
  fn(
    'SWITCHOFFSET',
    ['datetimeoffset', 'timezone'],
    'datetime',
    'Shifts a datetimeoffset to a different offset.'
  ),
  fn(
    'TODATETIMEOFFSET',
    ['datetime', 'timezone'],
    'datetime',
    'Attaches a time-zone offset to a datetime.'
  ),
  fn('CURRENT_TIMESTAMP', [], 'datetime', 'Current database system date and time.'),
  fn(
    'DATE_BUCKET',
    ['datepart', 'number', 'date', 'origin'],
    'datetime',
    'Returns the start date of the bucket for the date value. SQL Server 2022+.',
    'DATE_BUCKET(${1:week}, ${2:1}, ${3:date})$0'
  ),

  // ── Numeric ──
  fn('CEILING', ['num'], 'numeric', 'Smallest integer not less than the argument.'),
  fn('FLOOR', ['num'], 'numeric', 'Largest integer not greater than the argument.'),
  fn('POWER', ['base', 'exp'], 'numeric', 'base raised to the power exp.'),
  fn('SQRT', ['num'], 'numeric', 'Square root.'),
  fn('SQUARE', ['num'], 'numeric', 'The argument multiplied by itself.'),
  fn('EXP', ['num'], 'numeric', 'e raised to the given power.'),
  fn('LOG', ['num', 'base'], 'numeric', 'Natural logarithm, or logarithm to a given base.'),
  fn('LOG10', ['num'], 'numeric', 'Base-10 logarithm.'),
  fn('RAND', ['seed'], 'numeric', 'Pseudo-random float between 0 and 1.'),
  fn('SIGN', ['num'], 'numeric', 'Sign of the argument: -1, 0 or 1.'),
  fn('PI', [], 'numeric', 'The constant pi.'),
  fn('DEGREES', ['radians'], 'numeric', 'Converts radians to degrees.'),
  fn('RADIANS', ['degrees'], 'numeric', 'Converts degrees to radians.'),
  fn(
    'GREATEST',
    ['val1', 'val2'],
    'numeric',
    'Returns the maximum value from a list of expressions. SQL Server 2022+.'
  ),
  fn(
    'LEAST',
    ['val1', 'val2'],
    'numeric',
    'Returns the minimum value from a list of expressions. SQL Server 2022+.'
  ),
  fn(
    'GENERATE_SERIES',
    ['start', 'stop', 'step'],
    'numeric',
    'Table-valued function generating a series of numbers. SQL Server 2022+.',
    'GENERATE_SERIES(${1:start}, ${2:stop}, ${3:step})$0'
  ),

  // ── Conversion & conditional ──
  fn(
    'CONVERT',
    ['type', 'expr', 'style'],
    'conversion',
    'Converts a value to the given type using a style code.',
    'CONVERT(${1:type}, ${2:expr})$0'
  ),
  fn(
    'TRY_CAST',
    ['expr', 'type'],
    'conversion',
    'Like CAST, but returns NULL instead of failing.',
    'TRY_CAST(${1:expr} AS ${2:type})$0'
  ),
  fn(
    'TRY_CONVERT',
    ['type', 'expr'],
    'conversion',
    'Like CONVERT, but returns NULL instead of failing.'
  ),
  fn(
    'PARSE',
    ['str', 'type'],
    'conversion',
    'Parses a string to the given type using .NET conventions.',
    'PARSE(${1:str} AS ${2:type})$0'
  ),
  fn(
    'TRY_PARSE',
    ['str', 'type'],
    'conversion',
    'Like PARSE, but returns NULL instead of failing.'
  ),
  fn('ISNULL', ['expr', 'fallback'], 'conditional', 'Returns the fallback when expr is NULL.'),
  fn(
    'IIF',
    ['condition', 'then', 'else'],
    'conditional',
    'Returns then when the condition is true, otherwise else.'
  ),
  fn(
    'CHOOSE',
    ['index', 'val1', 'val2'],
    'conditional',
    'Returns the item at the given 1-based index.'
  ),
  fn(
    'ISNUMERIC',
    ['expr'],
    'conditional',
    'Whether the expression can be converted to a numeric type.'
  ),

  // ── System ──
  fn('NEWID', [], 'system', 'Generates a random uniqueidentifier.'),
  fn(
    'NEWSEQUENTIALID',
    [],
    'system',
    'Generates a sequential uniqueidentifier. DEFAULT constraints only.'
  ),
  fn('SCOPE_IDENTITY', [], 'system', 'Last identity value generated in the current scope.'),
  fn(
    'IDENT_CURRENT',
    ['table_name'],
    'system',
    'Last identity value generated for a table, in any session.'
  ),
  fn(
    'HASHBYTES',
    ['algorithm', 'expr'],
    'system',
    "Hash of the expression, e.g. 'SHA2_256'.",
    "HASHBYTES('${1:SHA2_256}', ${2:expr})$0"
  ),
  fn('CHECKSUM', ['expr'], 'system', 'Hash over the arguments, for change detection.'),
  fn('BINARY_CHECKSUM', ['expr'], 'system', 'Binary-sensitive checksum over the arguments.'),
  fn('DB_NAME', ['database_id'], 'system', 'Name of the given or current database.'),
  fn('SCHEMA_NAME', ['schema_id'], 'system', 'Name of the given or current schema.'),
  fn('OBJECT_NAME', ['object_id'], 'system', 'Name of a schema-scoped object.'),
  fn('OBJECT_ID', ['object_name'], 'system', 'Id of a schema-scoped object.'),
  fn('USER_NAME', ['id'], 'system', 'Database user name.'),
  fn('SUSER_SNAME', ['sid'], 'system', 'Login name for a security identifier.'),
  fn('SESSION_USER', [], 'system', 'Current session user name.'),
  fn('SYSTEM_USER', [], 'system', 'Login name of the current user.'),
  fn('ERROR_MESSAGE', [], 'system', 'Message text of the error caught by CATCH.'),
  fn('ERROR_NUMBER', [], 'system', 'Number of the error caught by CATCH.'),
  fn('ERROR_SEVERITY', [], 'system', 'Severity of the error caught by CATCH.'),
  fn('ERROR_LINE', [], 'system', 'Line number where the caught error occurred.'),
  fn('ERROR_PROCEDURE', [], 'system', 'Procedure in which the caught error occurred.'),
  fn('ERROR_STATE', [], 'system', 'State of the error caught by CATCH.'),
  fn('sp_help', ['objname'], 'system', 'Reports information about a database object.'),
  fn('sp_helptext', ['objname'], 'system', 'Displays the definition of a user-defined object.'),
  fn('sp_who2', ['loginame'], 'system', 'Reports current users, sessions, and processes.'),
  fn(
    'sp_executesql',
    ['stmt', 'params'],
    'system',
    'Executes a dynamically built Transact-SQL statement or batch.'
  ),
  fn(
    'sp_rename',
    ['objname', 'newname', 'objtype'],
    'system',
    'Changes the name of a user-created object in the current database.'
  )
];

export const mssqlKeywordCatalog: DialectKeywordCatalog = {
  dialect: 'mssql',
  keywords,
  types,
  phrases,
  functions: [...ANSI_AGGREGATES, ...ANSI_WINDOW, ...ANSI_SCALAR, ...ownFunctions]
};
