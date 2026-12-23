// ──────────────────────────────────────────────
// keywords/esql.ts — ES|QL (piped query language) commands, keywords,
// and function catalog.
// ──────────────────────────────────────────────

import { fn, type SqlFunctionDef } from '@host/renderer/sqlKeywords';

export interface EsqlCommandDef {
  name: string;
  doc: string;
  snippet: string;
}

export const ESQL_COMMANDS: EsqlCommandDef[] = [
  {
    name: 'FROM',
    doc: 'Source data from an index, index pattern, alias, or data stream.',
    snippet: 'FROM ${1:index_name}'
  },
  {
    name: 'WHERE',
    doc: 'Filter rows matching a boolean condition (e.g. status == "active" AND count > 5).',
    snippet: 'WHERE ${1:condition}'
  },
  {
    name: 'EVAL',
    doc: 'Compute and append new columns or modify existing column values.',
    snippet: 'EVAL ${1:new_column} = ${2:expression}'
  },
  {
    name: 'STATS',
    doc: 'Calculate aggregations (COUNT, AVG, SUM, MIN, MAX, etc.), optionally grouped BY fields.',
    snippet: 'STATS ${1:count = COUNT()} BY ${2:group_field}'
  },
  {
    name: 'SORT',
    doc: 'Sort rows by one or more fields in ascending or descending order.',
    snippet: 'SORT ${1:field} ${2|ASC,DESC|}'
  },
  {
    name: 'LIMIT',
    doc: 'Cap the maximum number of rows returned by the query.',
    snippet: 'LIMIT ${1:50}'
  },
  {
    name: 'KEEP',
    doc: 'Retain only the specified columns in the output, discarding all others.',
    snippet: 'KEEP ${1:field1}, ${2:field2}'
  },
  {
    name: 'DROP',
    doc: 'Exclude the specified columns from the query output.',
    snippet: 'DROP ${1:field1}, ${2:field2}'
  },
  {
    name: 'RENAME',
    doc: 'Rename one or more existing columns to new names.',
    snippet: 'RENAME ${1:old_name} AS ${2:new_name}'
  },
  {
    name: 'DISSECT',
    doc: 'Extract structured fields from a string column using pattern delimiters.',
    snippet: 'DISSECT ${1:field} "${2:%{pattern}}"'
  },
  {
    name: 'GROK',
    doc: 'Extract structured fields from a string column using regular expression grok patterns.',
    snippet: 'GROK ${1:field} "${2:%{PATTERN:name}}"'
  },
  {
    name: 'ENRICH',
    doc: 'Enrich rows with data from another index using an enrich policy.',
    snippet: 'ENRICH ${1:enrich_policy} ON ${2:match_field}'
  },
  {
    name: 'ROW',
    doc: 'Generate static inline rows for testing, constant tables, or mock data.',
    snippet: 'ROW ${1:col1} = ${2:value1}'
  },
  {
    name: 'METADATA',
    doc: 'Include the document metadata columns (_index, _id, _version) in the query output.',
    snippet: 'METADATA ${1:_index, _id}'
  },
  {
    name: 'SHOW',
    doc: 'Display engine metadata (SHOW INFO) or list available functions (SHOW FUNCTIONS).',
    snippet: 'SHOW ${1|INFO,FUNCTIONS|}'
  },
  {
    name: 'INLINE',
    doc: 'Define inline table structures and rows.',
    snippet: 'INLINE'
  }
];

export const ESQL_KEYWORDS = [
  'AS',
  'ASC',
  'AND',
  'BETWEEN',
  'BY',
  'DESC',
  'FALSE',
  'FIRST',
  'FROM',
  'IN',
  'IS',
  'LAST',
  'LIKE',
  'NOT',
  'NULL',
  'NULLS',
  'OR',
  'RLIKE',
  'TRUE'
];

export const ESQL_FUNCTIONS: SqlFunctionDef[] = [
  // ── Aggregations (STATS) ───────────────────────────────────────────────────
  fn('AVG', ['field'], 'aggregate', 'Calculates the arithmetic average of numeric values.'),
  fn('COUNT', [], 'aggregate', 'Returns the total number of rows or non-null values.', 'COUNT()$0'),
  fn(
    'COUNT_DISTINCT',
    ['field'],
    'aggregate',
    'Calculates the approximate number of distinct values (cardinality).'
  ),
  fn('MAX', ['field'], 'aggregate', 'Returns the maximum value of a field across rows.'),
  fn('MIN', ['field'], 'aggregate', 'Returns the minimum value of a field across rows.'),
  fn('SUM', ['field'], 'aggregate', 'Calculates the sum of numeric values across rows.'),
  fn('MEDIAN', ['field'], 'aggregate', 'Calculates the 50th percentile (median) value.'),
  fn(
    'PERCENTILE',
    ['field', 'percent'],
    'aggregate',
    'Calculates the specified percentile value (0 to 100).'
  ),
  fn('TOP', ['field', 'n'], 'aggregate', 'Returns the top n most frequent values for a field.'),

  // ── Math / Numeric ─────────────────────────────────────────────────────────
  fn('ABS', ['x'], 'numeric', 'Absolute value of x.'),
  fn('ACOS', ['x'], 'numeric', 'Arccosine of x in radians.'),
  fn('ASIN', ['x'], 'numeric', 'Arcsine of x in radians.'),
  fn('ATAN', ['x'], 'numeric', 'Arctangent of x in radians.'),
  fn('ATAN2', ['y', 'x'], 'numeric', 'Angle theta between positive x-axis and point (x, y).'),
  fn('CBRT', ['x'], 'numeric', 'Cube root of x.'),
  fn('CEIL', ['x'], 'numeric', 'Smallest integer greater than or equal to x.'),
  fn('COS', ['x'], 'numeric', 'Cosine of x (in radians).'),
  fn('COSH', ['x'], 'numeric', 'Hyperbolic cosine of x.'),
  fn('DEGREES', ['x'], 'numeric', 'Converts radians to degrees.'),
  fn('E', [], 'numeric', 'Euler’s number e constant.', 'E()$0'),
  fn('EXP', ['x'], 'numeric', 'Natural exponential e^x.'),
  fn('FLOOR', ['x'], 'numeric', 'Largest integer less than or equal to x.'),
  fn('HYPOT', ['x', 'y'], 'numeric', 'Hypotenuse sqrt(x^2 + y^2).'),
  fn('LOG', ['x'], 'numeric', 'Natural logarithm (base e) of x.'),
  fn('LOG10', ['x'], 'numeric', 'Base-10 logarithm of x.'),
  fn('PI', [], 'numeric', 'Value of pi constant.', 'PI()$0'),
  fn('POW', ['x', 'y'], 'numeric', 'Raises x to the power of y.'),
  fn('RADIANS', ['x'], 'numeric', 'Converts degrees to radians.'),
  fn('RANDOM', [], 'numeric', 'Random float between 0.0 and 1.0.', 'RANDOM()$0'),
  fn('ROUND', ['x', 'digits'], 'numeric', 'Rounds x to specified decimal digits (default 0).'),
  fn('SIGNUM', ['x'], 'numeric', 'Sign of x (-1, 0, or 1).'),
  fn('SIN', ['x'], 'numeric', 'Sine of x (in radians).'),
  fn('SINH', ['x'], 'numeric', 'Hyperbolic sine of x.'),
  fn('SQRT', ['x'], 'numeric', 'Square root of x.'),
  fn('TAN', ['x'], 'numeric', 'Tangent of x (in radians).'),
  fn('TANH', ['x'], 'numeric', 'Hyperbolic tangent of x.'),
  fn('TAU', [], 'numeric', 'Value of tau (2 * pi) constant.', 'TAU()$0'),

  // ── String ─────────────────────────────────────────────────────────────────
  fn('CONCAT', ['str1', 'str2'], 'string', 'Concatenates two or more strings into one.'),
  fn('ENDS_WITH', ['str', 'suffix'], 'string', 'Returns true if str ends with suffix.'),
  fn(
    'INDEX_OF',
    ['str', 'substring'],
    'string',
    'First position of substring in str (1-based, 0 if not found).'
  ),
  fn('LEFT', ['str', 'length'], 'string', 'Returns the leftmost length characters of str.'),
  fn('LENGTH', ['str'], 'string', 'Number of characters in str.'),
  fn('LTRIM', ['str'], 'string', 'Removes leading whitespace from str.'),
  fn(
    'REPLACE',
    ['str', 'target', 'replacement'],
    'string',
    'Replaces occurrences of target with replacement in str.'
  ),
  fn('RIGHT', ['str', 'length'], 'string', 'Returns the rightmost length characters of str.'),
  fn('RTRIM', ['str'], 'string', 'Removes trailing whitespace from str.'),
  fn('SPLIT', ['str', 'delimiter'], 'string', 'Splits str into an array by delimiter.'),
  fn('STARTS_WITH', ['str', 'prefix'], 'string', 'Returns true if str starts with prefix.'),
  fn(
    'SUBSTRING',
    ['str', 'start', 'length'],
    'string',
    'Sub-slice of str starting at 1-based start.'
  ),
  fn('TOLOWER', ['str'], 'string', 'Converts string to lowercase.'),
  fn('TOUPPER', ['str'], 'string', 'Converts string to uppercase.'),
  fn('TRIM', ['str'], 'string', 'Removes leading and trailing whitespace from str.'),
  fn('TO_STRING', ['value'], 'string', 'Converts any value to its string representation.'),

  // ── Date / Time ────────────────────────────────────────────────────────────
  fn(
    'AUTO_DATE_HISTOGRAM',
    ['date_col', 'target_buckets'],
    'datetime',
    'Generates dynamically sized date histogram buckets.'
  ),
  fn(
    'DATE_DIFF',
    ['unit', 'date1', 'date2'],
    'datetime',
    'Difference between date1 and date2 in unit (year, month, day, hour, minute, second).'
  ),
  fn(
    'DATE_EXTRACT',
    ['part', 'date'],
    'datetime',
    'Extracts date part (year, month, day, hour, minute, second) from date.'
  ),
  fn(
    'DATE_FORMAT',
    ['date', 'format'],
    'datetime',
    'Formats date as a string using pattern format.'
  ),
  fn(
    'DATE_PARSE',
    ['format', 'str'],
    'datetime',
    'Parses a date string into a date according to format.'
  ),
  fn(
    'DATE_TRUNC',
    ['unit', 'date'],
    'datetime',
    'Truncates date to specified unit interval (year, month, day, hour, minute).'
  ),
  fn('NOW', [], 'datetime', 'Current date and time in UTC.', 'NOW()$0'),
  fn('TODAY', [], 'datetime', 'Current date at midnight (00:00:00) UTC.', 'TODAY()$0'),
  fn('TO_DATETIME', ['str'], 'datetime', 'Converts date string or epoch timestamp to datetime.'),

  // ── Conditional / Null Handling ────────────────────────────────────────────
  fn(
    'CASE',
    ['cond1', 'val1', 'default'],
    'conditional',
    'Conditional branching evaluated in order.',
    'CASE(${1:cond1}, ${2:val1}, ${3:default})$0'
  ),
  fn('COALESCE', ['val1', 'val2'], 'conditional', 'Returns the first non-null argument.'),
  fn('GREATEST', ['val1', 'val2'], 'conditional', 'Returns the largest value among arguments.'),
  fn('LEAST', ['val1', 'val2'], 'conditional', 'Returns the smallest value among arguments.'),
  fn('IS_NOT_NULL', ['val'], 'conditional', 'Returns true if val is not null.'),
  fn('IS_NULL', ['val'], 'conditional', 'Returns true if val is null.'),

  // ── Type Conversions ───────────────────────────────────────────────────────
  fn('TO_BOOLEAN', ['v'], 'conversion', 'Converts value to boolean.'),
  fn(
    'TO_CARTESIANPOINT',
    ['x', 'y'],
    'conversion',
    'Constructs a cartesian point from (x, y) coordinates.'
  ),
  fn('TO_CARTESIANSHAPE', ['wkt'], 'conversion', 'Constructs a cartesian shape from WKT geometry.'),
  fn('TO_DOUBLE', ['v'], 'conversion', 'Converts numeric or string value to double.'),
  fn(
    'TO_GEOPOINT',
    ['lat', 'lon'],
    'conversion',
    'Constructs a geo-point from latitude and longitude.'
  ),
  fn('TO_GEOSHAPE', ['wkt'], 'conversion', 'Constructs a geo-shape from WKT geometry.'),
  fn('TO_INTEGER', ['v'], 'conversion', 'Converts value to 32-bit integer.'),
  fn('TO_IP', ['v'], 'conversion', 'Converts string value to IP address type.'),
  fn('TO_LONG', ['v'], 'conversion', 'Converts value to 64-bit integer.'),
  fn('TO_VERSION', ['v'], 'conversion', 'Converts string to software version type.')
];
