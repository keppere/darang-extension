import { describe, it, expect } from 'vitest';
import {
  parseCollations,
  parseStoredView,
  parseIndexColumns,
  parseReferencedTable,
  withoutOwnCast,
  splitTopLevel
} from './duckdbDdl';

describe('splitTopLevel', () => {
  it('splits on commas outside quotes and parentheses', () => {
    expect(splitTopLevel(`a, "b,c", lower(x, y), 'p,q'`)).toEqual([
      'a',
      '"b,c"',
      'lower(x, y)',
      `'p,q'`
    ]);
  });
});

describe('parseIndexColumns', () => {
  it('reads plain, quoted and expression entries as DuckDB stores them', () => {
    expect(parseIndexColumns('CREATE INDEX ix ON s1.p("name");')).toEqual({
      columns: ['name'],
      expressions: [false]
    });
    expect(
      parseIndexColumns(`CREATE UNIQUE INDEX ix ON "my s"."p t"(a, "b ""c""", lower(d));`)
    ).toEqual({ columns: ['a', 'b "c"', 'lower(d)'], expressions: [false, false, true] });
  });

  it('is not fooled by a parenthesis before ON, and returns nothing for missing SQL', () => {
    expect(parseIndexColumns('CREATE INDEX "weird(name" ON t(a);').columns).toEqual(['a']);
    expect(parseIndexColumns(null)).toEqual({ columns: [], expressions: [] });
    expect(parseIndexColumns('CREATE INDEX ix ON t')).toEqual({ columns: [], expressions: [] });
  });
});

describe('parseStoredView', () => {
  it('returns the SELECT of a stored view', () => {
    expect(parseStoredView('CREATE VIEW s1.vw AS SELECT * FROM s1.p;').body).toBe(
      'SELECT * FROM s1.p'
    );
    expect(parseStoredView('CREATE OR REPLACE VIEW "a b".v AS\nSELECT 1 AS x;\n').body).toBe(
      'SELECT 1 AS x'
    );
    expect(parseStoredView('CREATE VIEW v(a, b) AS SELECT 1, 2;').body).toBe('SELECT 1, 2');
    expect(
      parseStoredView('CREATE VIEW IF NOT EXISTS main.v AS WITH c AS (SELECT 1) SELECT * FROM c;')
        .body
    ).toBe('WITH c AS (SELECT 1) SELECT * FROM c');
  });

  it('reads the column list, with a parenthesis in a name', () => {
    expect(parseStoredView('CREATE VIEW v2 (aa, "b)c") AS SELECT 1, 2;')).toEqual({
      columns: 'aa, "b)c"',
      body: 'SELECT 1, 2'
    });
  });

  it('keeps an "AS" inside the body and handles missing SQL', () => {
    expect(parseStoredView('CREATE VIEW v AS SELECT a AS b FROM t;').body).toBe(
      'SELECT a AS b FROM t'
    );
    expect(parseStoredView(null).body).toBe('');
  });
});

describe('parseReferencedTable', () => {
  it('takes the schema and table from the constraint text', () => {
    expect(parseReferencedTable('FOREIGN KEY (pid) REFERENCES s1.p(id)')).toEqual({
      schema: 's1',
      table: 'p'
    });
    expect(parseReferencedTable('FOREIGN KEY (pid) REFERENCES p(id)')).toEqual({ table: 'p' });
    expect(parseReferencedTable('FOREIGN KEY (a) REFERENCES "my s"."t ""x"""(id)')).toEqual({
      schema: 'my s',
      table: 't "x"'
    });
    expect(parseReferencedTable('CHECK (a > 0)')).toBeNull();
    expect(parseReferencedTable(null)).toBeNull();
  });
});

describe('parseCollations', () => {
  it('finds the columns with a collation', () => {
    const sql = `CREATE TABLE t(id INTEGER PRIMARY KEY, code VARCHAR COLLATE nocase DEFAULT('a, COLLATE x') UNIQUE, "x,y" VARCHAR COLLATE "de.noaccent" NOT NULL, plain VARCHAR, CHECK((id > 0)));`;
    expect([...parseCollations(sql)]).toEqual([
      ['code', 'nocase'],
      ['x,y', 'de.noaccent']
    ]);
    expect(parseCollations(null).size).toBe(0);
  });
});

describe('withoutOwnCast', () => {
  it('takes off the cast to the type of the column and nothing else', () => {
    expect(withoutOwnCast('CAST((id + 1) AS INTEGER)', 'INTEGER')).toBe('(id + 1)');
    expect(withoutOwnCast('CAST(a AS INTEGER) + CAST(b AS INTEGER)', 'INTEGER')).toBe(
      'CAST(a AS INTEGER) + CAST(b AS INTEGER)'
    );
    expect(withoutOwnCast('CAST(a AS BIGINT)', 'INTEGER')).toBe('CAST(a AS BIGINT)');
  });
});
