import type { SqliteMasterQueryable } from './exportDdl';
import { asReal } from './sqliteValues';

/** The reading of a table for an export. */
interface ExportRowsPlan {
  select: string;
  formatRows: (rows: Record<string, unknown>[]) => Record<string, unknown>[];
}

/** A column that converts nothing it is given: without a type, `ANY` or `BLOB`. */
const keepsEveryType = (type: string) => /^(?:|any|.*blob.*)$/i.test(type.trim());

/** The value with the type it has in the table, which a number or the text of a large integer does not say. */
function storedValue(value: unknown, type: unknown): unknown {
  return type === 'real' && typeof value === 'number' ? asReal(value) : exactInteger(value, type);
}

const exactInteger = (value: unknown, type: unknown): unknown =>
  type === 'integer' && typeof value === 'string' ? BigInt(value) : value;

/**
 * The columns whose types are read along with the rows. A file of values needs them only for the key: the next page starts
 * after it, and an integer sorts before every text.
 */
export function typedColumns(
  columns: readonly { name: string; type: string }[],
  { format, keyCols }: { format: string; keyCols: readonly string[] }
): { name: string; restore: typeof storedValue }[] {
  const isCopy = format === 'sql' || format === 'connection';
  return columns
    .filter(({ name, type }) => keepsEveryType(type) && (isCopy || keyCols.includes(name)))
    .map(({ name }) => ({ name, restore: isCopy ? storedValue : exactInteger }));
}

/**
 * How the rows of a table are read for a script or a copy. A column that converts nothing would get the text of an integer
 * past 2^53, and 5 for 5.0, so the type of each of its values is read along with it.
 */
export async function sqliteExportRows(context: {
  adapter: SqliteMasterQueryable;
  database: string;
  tableName: string;
  keyCols: readonly string[];
  quote: (identifier: string) => string;
  format: string;
}): Promise<ExportRowsPlan> {
  const { adapter, database, tableName, keyCols, quote, format } = context;
  const { rows: columns } =
    format === 'sql' || format === 'connection' || keyCols.length > 0
      ? await adapter.query<{ name: string; type: string }>(
          'SELECT name, type FROM pragma_table_info(?)',
          [tableName],
          database
        )
      : { rows: [] };
  const typed = typedColumns(columns, context).map(column => ({
    ...column,
    typeKey: `type of ${column.name}\u0001`
  }));
  return {
    select: ['*', ...typed.map(c => `typeof(${quote(c.name)}) AS ${quote(c.typeKey)}`)].join(', '),
    formatRows(rows) {
      for (const row of rows) {
        for (const { name, typeKey, restore } of typed) {
          row[name] = restore(row[name], row[typeKey]);
          delete row[typeKey];
        }
      }
      return rows;
    }
  };
}
