import type { SqliteMasterQueryable } from './exportDdl';
import { asReal } from './sqliteValues';

/** The reading of a table for an export. */
interface ExportRowsPlan {
  select: string;
  formatRows: (rows: Record<string, unknown>[]) => Record<string, unknown>[];
}

/** A column that converts nothing it is given: without a type, `ANY` or `BLOB`. */
const keepsEveryType = (type: string) => /^(?:|any|.*blob.*)$/i.test(type.trim());

/**
 * How the rows of a table are read for a script or a copy. A column that converts nothing would get the text of an integer
 * past 2^53, and 5 for 5.0, so the type of each of its values is read along with it.
 */
export async function sqliteExportRows(context: {
  adapter: SqliteMasterQueryable;
  database: string;
  tableName: string;
  quote: (identifier: string) => string;
  format: string;
}): Promise<ExportRowsPlan> {
  const { adapter, database, tableName, quote, format } = context;
  const { rows: columns } =
    format === 'sql' || format === 'connection'
      ? await adapter.query<{ name: string; type: string }>(
          'SELECT name, type FROM pragma_table_info(?)',
          [tableName],
          database
        )
      : { rows: [] };
  const typed = columns
    .filter(({ type }) => keepsEveryType(type))
    .map(({ name }) => ({ name, typeKey: `type of ${name}\u0001` }));
  return {
    select: ['*', ...typed.map(c => `typeof(${quote(c.name)}) AS ${quote(c.typeKey)}`)].join(', '),
    formatRows(rows) {
      for (const row of rows) {
        for (const { name, typeKey } of typed) {
          const value = row[name];
          if (row[typeKey] === 'integer' && typeof value === 'string') row[name] = BigInt(value);
          if (row[typeKey] === 'real' && typeof value === 'number') row[name] = asReal(value);
          delete row[typeKey];
        }
      }
      return rows;
    }
  };
}
