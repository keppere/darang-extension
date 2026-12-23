// Multi-row INSERT statements for a repaired range. Every value is a bound text parameter cast to the column's own type
// (`$3::numeric(10,2)`), so the server parses it with the type's input function: nothing is quoted by hand, and a value that
// was read with `col::text` is written back bit for bit.

import type { Built } from '@host/main/backup';
import type { MirrorColumn, TableRef } from '@host/main/backup';
import { pgQualified } from './pgSql';

/** PostgreSQL's protocol carries at most 65 535 parameters per statement. */
const MAX_PARAMS = 60_000;
const MAX_ROWS_PER_INSERT = 1000;
const INSERT_BYTE_BUDGET = 4 * 1024 * 1024;

const sizeOf = (value: unknown): number => (typeof value === 'string' ? value.length + 8 : 8);

export function pgInserts(
  shape: { table: TableRef; columns: MirrorColumn[] },
  rows: Record<string, unknown>[],
  ctx: { q: (n: string) => string }
): Built[] {
  const { columns } = shape;
  if (rows.length === 0 || columns.length === 0) return [];
  const header =
    `INSERT INTO ${pgQualified(shape.table, ctx.q)} (${columns.map(c => ctx.q(c.name)).join(', ')})` +
    // A GENERATED ALWAYS identity column refuses a copied value without this; it is harmless for the others.
    `${columns.some(c => c.identity) ? ' OVERRIDING SYSTEM VALUE' : ''} VALUES `;
  const maxRows = Math.max(
    1,
    Math.min(MAX_ROWS_PER_INSERT, Math.floor(MAX_PARAMS / columns.length))
  );

  const statements: Built[] = [];
  let params: unknown[] = [];
  let tuples: string[] = [];
  let bytes = 0;
  const flush = () => {
    if (tuples.length === 0) return;
    statements.push({ sql: header + tuples.join(', '), params });
    params = [];
    tuples = [];
    bytes = 0;
  };
  for (const row of rows) {
    const rowBytes = columns.reduce((sum, c) => sum + sizeOf(row[c.name]), 0);
    if (tuples.length >= maxRows || (tuples.length > 0 && bytes + rowBytes > INSERT_BYTE_BUDGET)) {
      flush();
    }
    const placeholders = columns.map(c => {
      const value = row[c.name];
      params.push(value === null || value === undefined ? null : String(value));
      return `$${params.length}::${c.type}`;
    });
    tuples.push(`(${placeholders.join(', ')})`);
    bytes += rowBytes;
  }
  flush();
  return statements;
}
