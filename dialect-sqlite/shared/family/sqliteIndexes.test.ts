import { describe, expect, it } from 'vitest';
import { buildIndexSql, needsIndexSql, readIndexInfo } from './sqliteIndexes';

const row = { name: 'live', unique: 1, origin: 'c', partial: 1 };
const sql = 'CREATE UNIQUE INDEX "live" ON "t" (lower(a), "b" DESC) WHERE c IS NULL';
const columns = [
  { name: null, desc: 0, key: 1 },
  { name: 'b', desc: 1, key: 1 },
  { name: null, desc: 0, key: 0 }
];

describe('sqlite family indexes', () => {
  it('reads expressions, direction and condition, and writes the same index again', () => {
    const info = readIndexInfo(row, columns, sql);
    expect(info).toMatchObject({
      columns: ['lower(a)', 'b'],
      expressions: [true, false],
      descending: [false, true],
      predicate: 'c IS NULL',
      unique: true
    });
    expect(buildIndexSql('t', { ...info, indexType: 'BTREE', isPrimary: false })).toBe(sql);
  });

  it('needs the stored statement only for an index somebody created', () => {
    expect(needsIndexSql(row)).toBe(true);
    expect(needsIndexSql({ ...row, origin: 'u', partial: 0 })).toBe(false);
  });
});
