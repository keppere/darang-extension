import { describe, expect, it } from 'vitest';
import { mapResultColumns, parseEditSource, unquoteIdentifier } from './duckdbEditSource';

describe('parseEditSource', () => {
  it.each([
    ['SELECT * FROM t', ['t'], 't'],
    ['select a, b from main.t where a > 1 order by b limit 10;', ['main', 't'], 't'],
    ['SELECT t.* FROM cat.sch.t AS t', ['cat', 'sch', 't'], 't'],
    ['SELECT x.a FROM t x LIMIT 5 OFFSET 2', ['t'], 'x'],
    ['SELECT a AS first FROM "we""ird" WHERE a IN (SELECT id FROM other)', ['we"ird'], 'we"ird'],
    ['SELECT ALL * FROM t', ['t'], 't'],
    ['-- c\nSELECT * /* x */ FROM t', ['t'], 't']
  ])('accepts %s', (sql, parts, qualifier) => {
    const source = parseEditSource(sql);
    expect(source?.parts).toEqual(parts);
    expect(source?.qualifier).toBe(qualifier);
  });

  it.each([
    'SELECT DISTINCT a FROM t',
    'SELECT a FROM t JOIN u ON t.id = u.id',
    'SELECT a FROM t, u',
    'SELECT a, count(*) FROM t GROUP BY a',
    'SELECT * FROM t QUALIFY row_number() OVER () = 1',
    'SELECT * FROM t UNION ALL SELECT * FROM u',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    'SELECT * FROM (SELECT * FROM t)',
    'SELECT * FROM range(10)',
    'SELECT * FROM t SAMPLE 10',
    'SELECT 1',
    'FROM t',
    'SELECT * FROM t; SELECT * FROM u',
    'DELETE FROM t',
    'SELECT * FROM t.a.b.c',
    'SELECT a, FROM t'
  ])('rejects %s', sql => {
    expect(parseEditSource(sql)).toBeNull();
  });

  it('parses the select list', () => {
    expect(parseEditSource('SELECT a, t.b AS bee, a + 1 AS c, t.* FROM t')?.items).toEqual([
      { kind: 'column', name: 'a', alias: undefined },
      { kind: 'column', name: 'b', alias: 'bee' },
      { kind: 'expression', alias: 'c' },
      { kind: 'star' }
    ]);
  });

  it('does not take another table qualifier for a star over this table', () => {
    expect(parseEditSource('SELECT u.* FROM t')?.items).toEqual([
      { kind: 'expression', alias: undefined }
    ]);
  });
});

describe('mapResultColumns', () => {
  const columns = ['id', 'Name', 'qty'];

  it('maps a star to the columns of the table', () => {
    const source = parseEditSource('SELECT * FROM t')!;
    expect(mapResultColumns(source, 3, columns)).toEqual(['id', 'Name', 'qty']);
  });

  it('maps aliases back to the real column and marks expressions', () => {
    const source = parseEditSource('SELECT id AS key, name, qty * 2 AS double_qty FROM t')!;
    expect(mapResultColumns(source, 3, columns)).toEqual(['id', 'Name', null]);
  });

  it('tells apart two result columns of one name', () => {
    const swapped = parseEditSource('SELECT *, qty AS name FROM t')!;
    expect(mapResultColumns(swapped, 4, columns)).toEqual(['id', 'Name', 'qty', 'qty']);
  });

  it('does not let an aliased expression pass for the column it is named after', () => {
    const source = parseEditSource('SELECT *, qty * 2 AS id FROM t')!;
    expect(mapResultColumns(source, 4, columns)).toEqual(['id', 'Name', 'qty', null]);
  });

  it('gives up when an expression has no alias', () => {
    const source = parseEditSource('SELECT id, qty + 1 FROM t')!;
    expect(mapResultColumns(source, 2, columns)).toBeNull();
  });

  it('marks a name that is not in the table', () => {
    const source = parseEditSource('SELECT nope FROM t')!;
    expect(mapResultColumns(source, 1, columns)).toEqual([null]);
  });
});

describe('unquoteIdentifier', () => {
  it('unquotes and undoubles', () => {
    expect(unquoteIdentifier('"a""b"')).toBe('a"b');
    expect(unquoteIdentifier('plain')).toBe('plain');
  });
});
