import { RAW_SQL_MARKER } from '@host/shared/dialects/sqlValue';

/** Marks a text value that is already a complete T-SQL expression (see {@link sqlVariantLiteralExpression}). */
export { RAW_SQL_MARKER };

/**
 * T-SQL that turns a sql_variant column into the text of a typed literal, `CAST(N'…' AS <its base type>)`,
 * so a dump restores the value with the type it had (a date does not come back as a varchar). Text values
 * keep their length, decimals their precision and scale. The result starts with {@link RAW_SQL_MARKER}, which
 * the INSERT writer strips and writes verbatim. A base type not listed gives NULL (the writer then stores NULL
 * rather than a value of the wrong type).
 */
export function sqlVariantLiteralExpression(col: string): string {
  const bt = `CONVERT(NVARCHAR(30), SQL_VARIANT_PROPERTY(${col}, 'BaseType'))`;
  const prop = (p: string) => `CONVERT(NVARCHAR(10), SQL_VARIANT_PROPERTY(${col}, '${p}'))`;
  const charLen = `CONVERT(NVARCHAR(10), CONVERT(INT, SQL_VARIANT_PROPERTY(${col}, 'MaxLength')) / 2)`;
  // N'<text>' with every quote doubled
  const text = (expr: string) => `N'''' + REPLACE(${expr}, '''', '''''') + N''''`;
  const cast = (inner: string, type: string) => `N'CAST(' + ${inner} + N' AS ${type})'`;
  const when = (type: string, branch: string) => `WHEN N'${type}' THEN ${branch}`;
  const plain = (type: string, style = '') =>
    when(type, cast(`CONVERT(NVARCHAR(60), ${col}${style})`, type));
  const dated = (type: string, withScale: boolean) =>
    when(
      type,
      withScale
        ? `N'CAST(' + ${text(`CONVERT(NVARCHAR(40), ${col}, 121)`)} + N' AS ${type}(' + ${prop('Scale')} + N'))'`
        : cast(text(`CONVERT(NVARCHAR(40), ${col}, 121)`), type)
    );

  return [
    `CASE WHEN ${col} IS NULL THEN NULL ELSE NCHAR(1) + N'RAW' + NCHAR(1) + CASE ${bt}`,
    plain('bigint'),
    plain('int'),
    plain('smallint'),
    plain('tinyint'),
    plain('bit'),
    when(
      'decimal',
      `N'CAST(' + CONVERT(NVARCHAR(60), ${col}) + N' AS decimal(' + ${prop('Precision')} + N',' + ${prop('Scale')} + N'))'`
    ),
    when(
      'numeric',
      `N'CAST(' + CONVERT(NVARCHAR(60), ${col}) + N' AS numeric(' + ${prop('Precision')} + N',' + ${prop('Scale')} + N'))'`
    ),
    plain('money', ', 2'),
    plain('smallmoney', ', 2'),
    when('float', cast(`CONVERT(NVARCHAR(40), CAST(${col} AS FLOAT), 3)`, 'float')),
    when('real', cast(`CONVERT(NVARCHAR(40), CAST(${col} AS FLOAT), 3)`, 'real')),
    when('date', cast(text(`CONVERT(NVARCHAR(40), ${col}, 23)`), 'date')),
    dated('time', true),
    dated('datetime', false),
    dated('smalldatetime', false),
    dated('datetime2', true),
    dated('datetimeoffset', true),
    when('uniqueidentifier', cast(text(`CONVERT(NVARCHAR(40), ${col})`), 'uniqueidentifier')),
    when(
      'varchar',
      `N'CAST(N' + ${text(`CONVERT(NVARCHAR(MAX), ${col})`)} + N' AS varchar(' + ${prop('MaxLength')} + N'))'`
    ),
    when(
      'char',
      `N'CAST(N' + ${text(`CONVERT(NVARCHAR(MAX), ${col})`)} + N' AS char(' + ${prop('MaxLength')} + N'))'`
    ),
    when(
      'nvarchar',
      `N'CAST(N' + ${text(`CONVERT(NVARCHAR(4000), ${col})`)} + N' AS nvarchar(' + ${charLen} + N'))'`
    ),
    when(
      'nchar',
      `N'CAST(N' + ${text(`CONVERT(NVARCHAR(4000), ${col})`)} + N' AS nchar(' + ${charLen} + N'))'`
    ),
    when(
      'varbinary',
      `N'CAST(' + CONVERT(NVARCHAR(MAX), CAST(${col} AS VARBINARY(8000)), 1) + N' AS varbinary(' + ${prop('MaxLength')} + N'))'`
    ),
    when(
      'binary',
      `N'CAST(' + CONVERT(NVARCHAR(MAX), CAST(${col} AS VARBINARY(8000)), 1) + N' AS binary(' + ${prop('MaxLength')} + N'))'`
    ),
    'ELSE NULL END END'
  ].join('\n    ');
}
