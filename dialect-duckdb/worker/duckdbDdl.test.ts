import { describe, it, expect } from 'vitest';
import {
  extractViewBody,
  parseIndexColumns,
  parseReferencedTable,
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

describe('extractViewBody', () => {
  it('returns the SELECT of a stored view', () => {
    expect(extractViewBody('CREATE VIEW s1.vw AS SELECT * FROM s1.p;')).toBe('SELECT * FROM s1.p');
    expect(extractViewBody('CREATE OR REPLACE VIEW "a b".v AS\nSELECT 1 AS x;\n')).toBe(
      'SELECT 1 AS x'
    );
    expect(extractViewBody('CREATE VIEW v(a, b) AS SELECT 1, 2;')).toBe('SELECT 1, 2');
    expect(
      extractViewBody('CREATE VIEW IF NOT EXISTS main.v AS WITH c AS (SELECT 1) SELECT * FROM c;')
    ).toBe('WITH c AS (SELECT 1) SELECT * FROM c');
  });

  it('keeps an "AS" inside the body and handles missing SQL', () => {
    expect(extractViewBody('CREATE VIEW v AS SELECT a AS b FROM t;')).toBe('SELECT a AS b FROM t');
    expect(extractViewBody(null)).toBe('');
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
