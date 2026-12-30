import {
  keepsEveryType,
  type sqliteExportRows,
  storedValue
} from '@ext/dialect-sqlite/shared/family/exportRows';

/** The most columns D1 gives in one result. The adapter needs one of them to read integers and infinity exactly. */
const MAX_RESULT_COLUMNS = 100;
const TYPES_COLUMN = 'types\u0001';

/**
 * How the rows of a table are read for an export. The adapter reads the values exactly; the types of those in a column that
 * converts nothing come along in one column more. A table too wide for that is refused: its values could be other ones.
 */
export async function d1ExportRows({
  adapter,
  database,
  tableName,
  quote,
  format
}: Parameters<typeof sqliteExportRows>[0]): Promise<Awaited<ReturnType<typeof sqliteExportRows>>> {
  const { rows: columns } = await adapter.query<{ name: string; type: string }>(
    'SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden <> 1',
    [tableName],
    database
  );
  const isCopy = format === 'sql' || format === 'connection';
  const typed = isCopy ? columns.filter(({ type }) => keepsEveryType(type)) : [];
  const extra = typed.length > 0 ? 2 : 1;
  if (columns.length + extra > MAX_RESULT_COLUMNS) {
    throw new Error(
      `"${tableName}" has ${columns.length} columns. D1 gives ${MAX_RESULT_COLUMNS} at a time, and ${extra} of them are needed ` +
        'to read large numbers exactly, so an export could write other values. Nothing of this table was exported.'
    );
  }
  if (typed.length === 0) return { select: '*', formatRows: rows => rows };
  const types = typed.map(({ name }) => `typeof(${quote(name)})`).join(', ');
  return {
    select: `*, json_array(${types}) AS ${quote(TYPES_COLUMN)}`,
    formatRows(rows) {
      for (const row of rows) {
        const rowTypes = JSON.parse(String(row[TYPES_COLUMN])) as string[];
        typed.forEach(({ name }, i) => (row[name] = storedValue(row[name], rowTypes[i])));
        delete row[TYPES_COLUMN];
      }
      return rows;
    }
  };
}
