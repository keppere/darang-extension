import { quoteBracket, type DatabaseAdapter } from '@host/main/dialects';

interface PartitionRow {
  scheme: string;
  partition_function: string;
  column_name: string;
  parameter_type: string;
  max_length: number;
  precision: number;
  scale: number;
  is_right: boolean;
}

interface TablePartitioning {
  /** Makes the function and the scheme where they are missing. */
  setup: string;
  /** What `CREATE TABLE … ON` names. */
  storedOn: string;
  /** The indexes that are not divided like the rows. */
  undividedIndexes: ReadonlySet<string>;
}

const text = (value: string) => `N'${value.replace(/'/g, "''")}'`;

function typeName({ parameter_type, max_length, precision, scale }: PartitionRow): string {
  if (/^n(?:var)?char$/.test(parameter_type)) return `${parameter_type}(${max_length / 2})`;
  if (/^(?:var)?(?:char|binary)$/.test(parameter_type)) return `${parameter_type}(${max_length})`;
  if (/^(?:decimal|numeric)$/.test(parameter_type))
    return `${parameter_type}(${precision}, ${scale})`;
  if (/^(?:datetime2|datetimeoffset|time)$/.test(parameter_type))
    return `${parameter_type}(${scale})`;
  return parameter_type;
}

/** Each boundary as a literal: `CONVERT` gives a sql_variant no style, so it is cast to its own type first. */
const BOUNDARIES = `
  SELECT CASE
    WHEN v.value IS NULL THEN N'NULL'
    WHEN t.base LIKE N'%int' OR t.base IN (N'bit', N'decimal', N'numeric') THEN CONVERT(NVARCHAR(100), v.value)
    WHEN t.base LIKE N'%money' THEN CONVERT(NVARCHAR(100), CAST(v.value AS MONEY), 2)
    WHEN t.base IN (N'float', N'real') THEN CONVERT(NVARCHAR(100), CAST(v.value AS FLOAT), 3)
    WHEN t.base LIKE N'%binary' THEN CONVERT(NVARCHAR(MAX), CAST(v.value AS VARBINARY(8000)), 1)
    WHEN t.base LIKE N'%datetime' THEN QUOTENAME(CONVERT(NVARCHAR(100), CAST(v.value AS DATETIME), 126), '''')
    WHEN t.base = N'date' THEN QUOTENAME(CONVERT(NVARCHAR(100), CAST(v.value AS DATE), 126), '''')
    WHEN t.base = N'datetime2' THEN QUOTENAME(CONVERT(NVARCHAR(100), CAST(v.value AS DATETIME2(7)), 126), '''')
    WHEN t.base = N'datetimeoffset' THEN QUOTENAME(CONVERT(NVARCHAR(100), CAST(v.value AS DATETIMEOFFSET(7)), 126), '''')
    ELSE N'N''' + REPLACE(CONVERT(NVARCHAR(MAX), v.value), N'''', N'''''') + N'''' END AS boundary
  FROM sys.partition_range_values v
  JOIN sys.partition_functions f ON f.function_id = v.function_id
  CROSS APPLY (SELECT CONVERT(NVARCHAR(128), SQL_VARIANT_PROPERTY(v.value, 'BaseType')) AS base) t
  WHERE f.name = @__p1
  ORDER BY v.boundary_id`;

/**
 * How the rows of a table are divided, or undefined when they are not. Every partition goes to PRIMARY: the file groups
 * belong to the server.
 */
export async function mssqlTablePartitioning(
  source: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<TablePartitioning | undefined> {
  const qualified = `${quoteBracket(schema)}.${quoteBracket(table)}`;
  const { rows } = await source.query<PartitionRow>(
    `SELECT ps.name AS scheme, pf.name AS partition_function, c.name AS column_name, ty.name AS parameter_type,
            pp.max_length, pp.precision, pp.scale, pf.boundary_value_on_right AS is_right
       FROM sys.indexes i
       JOIN sys.partition_schemes ps ON ps.data_space_id = i.data_space_id
       JOIN sys.partition_functions pf ON pf.function_id = ps.function_id
       JOIN sys.partition_parameters pp ON pp.function_id = pf.function_id
       JOIN sys.types ty ON ty.user_type_id = pp.system_type_id
       JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.partition_ordinal = 1
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(@__p1) AND i.index_id <= 1`,
    [qualified],
    database
  );
  const row = rows[0];
  if (!row) return undefined;

  const boundaries = await source.query<{ boundary: string }>(
    BOUNDARIES,
    [row.partition_function],
    database
  );
  const undivided = await source.query<{ name: string }>(
    `SELECT i.name FROM sys.indexes i
       JOIN sys.indexes stored ON stored.object_id = i.object_id AND stored.index_id <= 1
      WHERE i.object_id = OBJECT_ID(@__p1) AND i.index_id > 1 AND i.type = 2 AND i.data_space_id <> stored.data_space_id`,
    [qualified],
    database
  );
  const partitionFunction = quoteBracket(row.partition_function);
  const scheme = quoteBracket(row.scheme);
  return {
    setup:
      `IF NOT EXISTS (SELECT 1 FROM sys.partition_functions WHERE name = ${text(row.partition_function)})\n` +
      `  CREATE PARTITION FUNCTION ${partitionFunction} (${typeName(row)}) AS RANGE ${row.is_right ? 'RIGHT' : 'LEFT'} ` +
      `FOR VALUES (${boundaries.rows.map(b => b.boundary).join(', ')});\n` +
      `IF NOT EXISTS (SELECT 1 FROM sys.partition_schemes WHERE name = ${text(row.scheme)})\n` +
      `  CREATE PARTITION SCHEME ${scheme} AS PARTITION ${partitionFunction} ALL TO ([PRIMARY]);\n`,
    storedOn: `${scheme}(${quoteBracket(row.column_name)})`,
    undividedIndexes: new Set(undivided.rows.map(index => index.name))
  };
}
