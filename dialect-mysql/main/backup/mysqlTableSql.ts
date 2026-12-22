// MySQL's half of the table diff: the statements `mysqlHashSql.ts` builds, plus the INSERT writer and the table reload.
// TableSync reaches them through `TableSql` (`@host/main/backup`).

import { chunkRowsByByteBudget, estimateRowBytes, formatSqlValue } from '@host/main/dialects';
import { formatUnixTimestampToUtc } from '../export/exportSelectList';
import type { Built, MirrorColumn, TableRef, TableSql, TargetSession } from '@host/main/backup';
import {
  buildBoundariesSql,
  buildBoundarySql,
  buildBucketHashSql,
  buildRangeDeleteSql,
  buildRangeHashSql,
  buildRangeRowsSql,
  qualifiedTable,
  specialLiteral
} from './mysqlHashSql';

const MAX_ROWS_PER_INSERT = 1000;
const DEFAULT_INSERT_BYTES = 4 * 1024 * 1024;

/** TIMESTAMP columns arrive as epoch text (zone independent); the write session is in UTC, so write UTC text. */
export function normaliseRows(rows: Record<string, unknown>[], columns: MirrorColumn[]): void {
  const timestamps = columns.filter(c => /^timestamp\b/i.test(c.type.trim())).map(c => c.name);
  if (timestamps.length === 0) return;
  for (const row of rows) {
    for (const name of timestamps) {
      if (row[name] !== undefined && row[name] !== null) {
        row[name] = formatUnixTimestampToUtc(row[name]);
      }
    }
  }
}

/** Multi-row INSERT statements that stay under the packet limit. Values are written as the SQL dump writes them. */
export function buildInserts(
  shape: { table: TableRef; columns: MirrorColumn[] },
  rows: Record<string, unknown>[],
  ctx: { q: (n: string) => string; maxAllowedPacket?: number }
): string[] {
  if (rows.length === 0 || shape.columns.length === 0) return [];
  const header = `INSERT INTO ${qualifiedTable(shape.table, ctx.q)} (${shape.columns
    .map(c => ctx.q(c.name))
    .join(', ')}) VALUES `;
  // Text is longer than the row's raw size (escapes, doubled hex), so the budget leaves generous room.
  const budget = Math.min(
    DEFAULT_INSERT_BYTES,
    ctx.maxAllowedPacket && ctx.maxAllowedPacket > 0
      ? Math.floor(ctx.maxAllowedPacket / 4)
      : DEFAULT_INSERT_BYTES
  );
  return chunkRowsByByteBudget(rows, estimateRowBytes, MAX_ROWS_PER_INSERT, budget).map(
    chunk =>
      header +
      chunk
        .map(
          row =>
            `(${shape.columns.map(c => specialLiteral(c.type, row[c.name]) ?? formatSqlValue(row[c.name], 'mysql', c.type)).join(', ')})`
        )
        .join(', ')
  );
}

export const mysqlTableSql: TableSql = {
  rangeHash: buildRangeHashSql,
  boundary: buildBoundarySql,
  boundaries: buildBoundariesSql,
  bucketHash: buildBucketHashSql,
  rangeRows: buildRangeRowsSql,
  rangeDelete: buildRangeDeleteSql,
  unkeyedPage(args): Built {
    // The select list is the same one every other path reads with; the page has no order because there is no key.
    const range = buildRangeRowsSql({
      table: args.table,
      columns: args.columns,
      keyCols: [],
      keyTypes: {},
      range: { lo: null, hi: null },
      q: args.q
    });
    return {
      sql: `${range.sql} LIMIT ${args.limit} OFFSET ${args.offset}`,
      params: range.params
    };
  },
  async clearTable(session: TargetSession, table: TableRef, q) {
    const qt = qualifiedTable(table, q);
    try {
      await session.query(`TRUNCATE TABLE ${qt}`);
    } catch (err) {
      // ER_TRUNCATE_ILLEGAL_FK: another table's foreign key points here. DELETE has no such rule.
      const e = err as { code?: string; errno?: number };
      if (e?.code !== 'ER_TRUNCATE_ILLEGAL_FK' && e?.errno !== 1701) throw err;
      await session.query(`DELETE FROM ${qt}`);
    }
  },
  normaliseRows,
  inserts: (shape, rows, ctx) =>
    buildInserts(shape, rows, ctx).map(sql => ({ sql, params: [] as unknown[] }))
};
