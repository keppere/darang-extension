import { describe, it, expect } from 'vitest';
import { pgIdent as q } from './pgSql';
import {
  pgBoundaries,
  pgBoundary,
  pgBucketHash,
  pgRangeDelete,
  pgRangeHash,
  pgRangeRows,
  pgTableSql,
  rowTextExpression
} from './pgHashSql';
import { pgInserts } from './pgInserts';

const table = { database: 'shop', schema: 'app', table: 'orders' };
const columns = [
  { name: 'id', type: 'bigint' },
  { name: 'note', type: 'character varying(20)' }
];
const keyColumns = [{ name: 'id', type: 'bigint' }];
const keyTypes = { id: 'bigint', tenant: 'text' };

describe('rowTextExpression', () => {
  it('joins <length>:<text> pieces, and N for NULL, with nothing between them', () => {
    const sql = rowTextExpression(columns, 't', q);
    expect(sql).toBe(
      `COALESCE(length(t."id"::text)::text || ':' || t."id"::text, 'N') || ` +
        `COALESCE(length(t."note"::text)::text || ':' || t."note"::text, 'N')`
    );
  });

  it('is an empty text for a table with no copied column', () => {
    expect(rowTextExpression([], 't', q)).toBe(`''::text`);
  });
});

describe('pgRangeHash', () => {
  it('counts and sums two disjoint halves of one md5, inside an optimisation fence', () => {
    const built = pgRangeHash({
      table,
      columns,
      keyCols: ['id'],
      keyTypes,
      range: { lo: null, hi: null },
      q
    });
    expect(built.sql).toContain('count(*)::text AS n');
    expect(built.sql).toContain('substr(m, 1, 16)');
    expect(built.sql).toContain('substr(m, 17, 16)');
    expect(built.sql).toContain('OFFSET 0) d');
    expect(built.sql).toContain('FROM "app"."orders" AS t WHERE true');
    expect(built.params).toEqual([]);
  });

  it('casts each bound to the key column type and numbers the placeholders', () => {
    const built = pgRangeHash({
      table,
      columns,
      keyCols: ['tenant', 'id'],
      keyTypes: { tenant: 'text', id: 'bigint' },
      range: { lo: ['a', '5'], hi: ['b', '9'] },
      q
    });
    expect(built.sql).toContain(
      `(t."tenant", t."id") > ($1::text, $2::bigint) AND (t."tenant", t."id") <= ($3::text, $4::bigint)`
    );
    expect(built.params).toEqual(['a', '5', 'b', '9']);
  });

  it('hashes the whole table when there is no key', () => {
    const built = pgRangeHash({
      table,
      columns,
      keyCols: [],
      keyTypes: {},
      range: { lo: null, hi: null },
      q
    });
    expect(built.sql).toContain('WHERE true');
  });
});

describe('boundaries', () => {
  it('reads the key as text, qualified so ORDER BY means the column and not the text', () => {
    const built = pgBoundary({
      table,
      keyColumns,
      keyTypes,
      range: { lo: ['10'], hi: null },
      offset: 99,
      q
    });
    expect(built.sql).toContain('SELECT t."id"::text AS "id" FROM "app"."orders" AS t');
    expect(built.sql).toContain('t."id" > $1::bigint');
    expect(built.sql).toContain('ORDER BY t."id" LIMIT 1 OFFSET 99');
    expect(built.params).toEqual(['10']);
  });

  it('cuts a range with one window-function query', () => {
    const built = pgBoundaries({
      table,
      keyColumns,
      keyTypes,
      range: { lo: null, hi: ['500'] },
      step: 25,
      q
    });
    expect(built.sql).toContain('row_number() OVER (ORDER BY t."id")');
    expect(built.sql).toContain('WHERE x.rn % 25 = 0 ORDER BY x.rn');
    expect(built.params).toEqual(['500']);
  });
});

describe('pgBucketHash', () => {
  it('numbers the boundary placeholders before the range ones, in the order they appear in the text', () => {
    const built = pgBucketHash({
      table,
      columns,
      keyColumns,
      keyTypes,
      range: { lo: ['0'], hi: ['100'] },
      boundaries: [['10'], ['20']],
      q
    });
    expect(built.sql).toContain(
      'WHEN t."id" <= $1::bigint THEN 0 WHEN t."id" <= $2::bigint THEN 1 ELSE 2 END AS bucket'
    );
    expect(built.sql).toContain('t."id" > $3::bigint AND t."id" <= $4::bigint');
    expect(built.sql).toContain('GROUP BY bucket ORDER BY bucket');
    expect(built.params).toEqual(['10', '20', '0', '100']);
  });
});

describe('rows and deletes', () => {
  it('reads every column as text, ordered by the real key', () => {
    const built = pgRangeRows({
      table,
      columns,
      keyCols: ['id'],
      keyTypes,
      range: { lo: null, hi: ['5'] },
      q
    });
    expect(built.sql).toContain('t."id"::text AS "id", t."note"::text AS "note"');
    expect(built.sql).toContain('ORDER BY t."id"');
  });

  it('deletes by the same predicate', () => {
    const built = pgRangeDelete({
      table,
      keyCols: ['id'],
      keyTypes,
      range: { lo: ['1'], hi: ['9'] },
      q
    });
    expect(built.sql).toBe(
      'DELETE FROM "app"."orders" AS t WHERE t."id" > $1::bigint AND t."id" <= $2::bigint'
    );
  });

  it('pages a table with no key by ctid, which is stable inside a snapshot', () => {
    const page = pgTableSql.unkeyedPage({ table, columns, limit: 10, offset: 20, q });
    expect(page.sql).toContain('ORDER BY t.ctid LIMIT 10 OFFSET 20');
  });
});

describe('pgInserts', () => {
  const shape = { table, columns };

  it('binds every value as text and casts it to the column type', () => {
    const [stmt] = pgInserts(
      shape,
      [
        { id: '1', note: 'a' },
        { id: '2', note: null }
      ],
      { q }
    );
    expect(stmt.sql).toBe(
      `INSERT INTO "app"."orders" ("id", "note") VALUES ($1::bigint, $2::character varying(20)), ($3::bigint, $4::character varying(20))`
    );
    expect(stmt.params).toEqual(['1', 'a', '2', null]);
  });

  it('lets an identity column take the copied value', () => {
    const [stmt] = pgInserts(
      { table, columns: [{ name: 'id', type: 'bigint', identity: true }] },
      [{ id: '7' }],
      { q }
    );
    expect(stmt.sql).toContain('OVERRIDING SYSTEM VALUE VALUES');
  });

  it('stays under the protocol limit of 65 535 parameters', () => {
    const wide = Array.from({ length: 200 }, (_, i) => ({ name: `c${i}`, type: 'int' }));
    const rows = Array.from({ length: 1000 }, () =>
      Object.fromEntries(wide.map(c => [c.name, '1']))
    );
    const statements = pgInserts({ table, columns: wide }, rows, { q });
    expect(statements.length).toBeGreaterThan(1);
    for (const s of statements) expect(s.params.length).toBeLessThanOrEqual(65_535);
    expect(statements.reduce((n, s) => n + s.params.length, 0)).toBe(200 * 1000);
  });

  it('splits a batch whose text would be larger than the byte budget', () => {
    const big = 'x'.repeat(1024 * 1024);
    const statements = pgInserts(
      { table, columns: [{ name: 'v', type: 'text' }] },
      Array.from({ length: 6 }, () => ({ v: big })),
      { q }
    );
    expect(statements.length).toBeGreaterThanOrEqual(2);
  });

  it('writes nothing for no rows', () => {
    expect(pgInserts(shape, [], { q })).toEqual([]);
  });
});
