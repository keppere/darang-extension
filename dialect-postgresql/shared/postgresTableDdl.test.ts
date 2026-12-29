import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, IndexDefinition, TableDefinition } from '@shared/types/query.types';
import { columnTypeChange, defaultSql } from './postgresColumnDdl';
import { createTableStatements, editTableStatements } from './postgresTableDdl';

const column = (name: string, over: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  type: 'INTEGER',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...over
});
const table = (over: Partial<TableDefinition> = {}): TableDefinition => ({
  name: 't',
  columns: [column('a'), column('b')],
  indexes: [],
  ...over
});
const live: IndexDefinition = {
  name: 'live',
  columns: ['a'],
  unique: true,
  indexType: 'BTREE',
  isPrimary: false,
  predicate: '(b IS NULL)'
};

describe('editTableStatements', () => {
  it('has nothing to do for the table as the catalog spells it', () => {
    const old = table({
      columns: [
        column('a', { type: 'character varying(50)', defaultValue: "'x'::character varying" }),
        column('b', { type: 'timestamp(3) with time zone[]' }),
        column('m', { type: '"Mood"' })
      ],
      indexes: [live]
    });
    const edited = table({
      columns: [
        column('a', { type: 'VARCHAR', length: '50', defaultValue: 'x' }),
        column('b', { type: 'TIMESTAMPTZ', length: '3', isArray: true }),
        column('m', { type: 'Mood' })
      ],
      indexes: [{ ...live, predicate: 'b IS NULL', descending: [false] }]
    });
    expect(editTableStatements(edited, old)).toEqual([]);
  });

  it('keeps the primary key when its column is renamed', () => {
    const key = { isPrimaryKey: true, nullable: false };
    const edited = table({ columns: [column('id', { ...key, originalName: 'a' }), column('b')] });
    expect(
      editTableStatements(edited, table({ columns: [column('a', key), column('b')] }))
    ).toEqual(['ALTER TABLE "public"."t" RENAME COLUMN "a" TO "id"']);
  });

  it('drops a primary key by the name it has', () => {
    const id = column('id', { isPrimaryKey: true, nullable: false });
    const pk: IndexDefinition = { ...live, name: 'pk_t', columns: ['id'], predicate: undefined };
    const [sql] = editTableStatements(
      table({ columns: [{ ...id, isPrimaryKey: false }], indexes: [pk] }),
      table({ columns: [id], indexes: [pk] })
    );
    expect(sql).toContain('DROP CONSTRAINT "pk_t"');
  });

  it('leaves an index alone whose condition holds a parenthesis as text', () => {
    const before = table({ indexes: [{ ...live, predicate: "(a = ')')" }] });
    const after = table({ indexes: [{ ...live, predicate: "a = ')'" }] });
    expect(editTableStatements(after, before)).toEqual([]);
  });

  it('works in the schema of the table', () => {
    const statements = editTableStatements(
      table({ indexes: [{ ...live, name: 'live2' }] }),
      table({ indexes: [live] }),
      { schema: 'sales' }
    );
    expect(statements).toEqual([
      'DROP INDEX IF EXISTS "sales"."live"',
      'CREATE UNIQUE INDEX "live2" ON "sales"."t" ("a") WHERE (b IS NULL)'
    ]);
  });
});

describe('createTableStatements', () => {
  it('quotes a user type only when its name needs it', () => {
    const [sql] = createTableStatements(
      table({
        columns: [
          column('a', { type: 'mood' }),
          column('b', { type: 'Mood' }),
          column('c', { type: 'sales."Mood"', isArray: true })
        ]
      })
    );
    expect(sql).toContain('"a" mood NULL');
    expect(sql).toContain('"b" "Mood" NULL');
    expect(sql).toContain('"c" sales."Mood"[] NULL');
  });
});

describe('columnTypeChange', () => {
  const change = (from: string, to: string, length?: string) =>
    columnTypeChange('c', { type: from }, { type: to, length })?.sql;

  it.each([
    ['text', 'INTEGER', 'ALTER COLUMN "c" TYPE INTEGER USING "c"::INTEGER'],
    ['character varying(20)', 'DATE', 'ALTER COLUMN "c" TYPE DATE USING "c"::DATE'],
    ['integer', 'BOOLEAN', 'ALTER COLUMN "c" TYPE BOOLEAN USING "c"::BOOLEAN'],
    ['text', 'mood', 'ALTER COLUMN "c" TYPE mood USING "c"::mood']
  ])('%s to %s says how to convert', (from, to, sql) => {
    expect(change(from, to)).toBe(sql);
  });

  it.each([
    ['integer', 'BIGINT', undefined],
    ['text', 'VARCHAR', '10'],
    ['character varying(50)', 'VARCHAR', '10'],
    ['mood', 'TEXT', undefined],
    ['text', 'BPCHAR', '5'],
    ['timestamp without time zone', 'TIMESTAMPTZ', undefined]
  ])(
    '%s to %s leaves it to PostgreSQL, which refuses a value that does not fit',
    (from, to, length) => {
      expect(change(from, to, length)).not.toContain('USING');
    }
  );

  it('is none for another spelling of the same type', () => {
    expect(change('numeric(10,2)', 'DECIMAL', '10, 2')).toBeUndefined();
  });
});

describe('defaultSql', () => {
  it.each([
    ["it's", 'TEXT', "'it''s'"],
    ["'it''s'", 'TEXT', "'it''s'"],
    ["'a'::mood", 'mood', "'a'::mood"],
    ['0', 'VARCHAR', "'0'"],
    ['0', 'INTEGER', '0'],
    ['2024-01-01', 'DATE', "'2024-01-01'"],
    ['now()', 'TIMESTAMPTZ', 'now()'],
    ['gen_random_uuid()', 'UUID', 'gen_random_uuid()'],
    ['call(me)', 'TEXT', "'call(me)'"],
    ['Nullable', 'TEXT', "'Nullable'"],
    ['current_date_label', 'TEXT', "'current_date_label'"],
    ["string_to_array('a,b', ',')", 'text[]', "string_to_array('a,b', ',')"],
    ['0', 'BPCHAR', "'0'"]
  ])('%s for %s', (value, type, sql) => {
    expect(defaultSql(value, { type })).toBe(sql);
  });
});
