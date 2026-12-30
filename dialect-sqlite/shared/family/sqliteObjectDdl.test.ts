import { describe, expect, it } from 'vitest';
import { inSchema, readViewParts, viewSaveStatements } from './sqliteObjectDdl';

describe('readViewParts', () => {
  it.each([
    ['CREATE VIEW v AS SELECT 1 AS a', 'SELECT 1 AS a', ''],
    ['CREATE VIEW "as" ("as", [b)c])\nas\n  SELECT 1, 2', 'SELECT 1, 2', '("as", [b)c])'],
    [
      'CREATE VIEW v /* AS */ (a) -- AS\n AS WITH x AS (SELECT 1) SELECT * FROM x',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      '(a) -- AS'
    ]
  ])('splits %s', (sql, body, columnList) => {
    expect(readViewParts(sql)).toEqual({ body, columnList });
  });
});

describe('inSchema', () => {
  it.each([
    [
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END',
      'CREATE TRIGGER "a""b".tr AFTER INSERT ON t BEGIN SELECT 1; END'
    ],
    [
      'create trigger if not exists main . "x.y" after insert on t begin select 1; end',
      'create trigger if not exists "a""b"."x.y" after insert on t begin select 1; end'
    ]
  ])('names the schema in %s', (sql, expected) => {
    expect(inSchema(sql, 'a"b')).toBe(expected);
  });
});

describe('viewSaveStatements', () => {
  it('only creates a new view, so that a taken name is refused', () => {
    expect(viewSaveStatements({ definition: { name: 'v', body: ' SELECT 1;\n' } })).toEqual([
      'CREATE VIEW "v" AS SELECT 1',
      'SELECT 1 FROM "v" LIMIT 0'
    ]);
  });

  it('moves the triggers of a renamed view, but not the names in their bodies', () => {
    const trigger = (view: string) =>
      `CREATE TRIGGER t1 INSTEAD OF UPDATE OF "on" ON ${view} BEGIN UPDATE v SET a = 1 WHERE x = 'ON v'; END`;
    expect(
      viewSaveStatements({
        definition: { name: 'w', body: 'SELECT 1' },
        original: { name: 'v', sql: 'CREATE VIEW v (a) AS SELECT 2', triggers: [trigger('main.v')] }
      })
    ).toEqual([
      'DROP VIEW "v"',
      'CREATE VIEW "w" (a) AS SELECT 1',
      'SELECT 1 FROM "w" LIMIT 0',
      trigger('"w"')
    ]);
  });
});
