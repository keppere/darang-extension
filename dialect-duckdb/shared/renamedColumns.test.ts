import { describe, expect, it } from 'vitest';
import type {
  ColumnDefinition,
  ForeignKeyDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { withRenamedReferences } from './renamedColumns';

const column = (name: string, originalName = name): ColumnDefinition => ({
  name,
  originalName,
  type: 'VARCHAR',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false
});

const table = (columns: ColumnDefinition[], expression: string): TableDefinition => ({
  name: 't',
  columns,
  indexes: [],
  checks: [{ name: 'c', expression, enforced: true }]
});

const foreignKey = (key: Partial<ForeignKeyDefinition>): ForeignKeyDefinition => ({
  name: '',
  columns: [],
  referencedTable: 't',
  referencedColumns: ['id'],
  onUpdate: 'NO ACTION',
  onDelete: 'NO ACTION',
  ...key
});

describe('withRenamedReferences', () => {
  const renamed = (expression: string, columns = [column('full name', 'name'), column('s')]) => {
    const initial = table([column('name'), column('s')], expression);
    return withRenamedReferences(table(columns, expression), initial).checks?.[0].expression;
  };

  it.each([
    [`(length("name") > 0)`, `(length("full name") > 0)`],
    [`NAME <> 'name'`, `"full name" <> 'name'`],
    [`t.name <> s.name`, `t."full name" <> s.name`],
    [`name(name) <> ''`, `name("full name") <> ''`],
    [`s <> ''`, `s <> ''`]
  ])('%s', (before, after) => {
    expect(renamed(before)).toBe(after);
  });

  it('swaps two names', () => {
    expect(renamed('name < s', [column('s', 'name'), column('name', 's')])).toBe('"s" < "name"');
  });

  it.each([
    [
      `CASE WHEN date > DATE '2024-01-01' THEN "end" ELSE 1 END`,
      `CASE WHEN "day" > DATE '2024-01-01' THEN "last" ELSE 1 END`
    ],
    [`CAST(date AS date) = date::date`, `CAST("day" AS date) = "day"::date`],
    [`struct_pack(date := 1) = {date: 1}`, `struct_pack(date := 1) = {date: 1}`]
  ])('leaves keywords, types and field names alone: %s', (before, after) => {
    const columns = [column('day', 'date'), column('last', 'end')];
    const initial = table([column('date'), column('end')], before);
    const { checks } = withRenamedReferences(table(columns, before), initial);
    expect(checks?.[0].expression).toBe(after);
  });

  it('gives the table its new name', () => {
    const initial = table([column('t')], 't.t > t');
    const { checks } = withRenamedReferences({ ...initial, name: 'u' }, initial);
    expect(checks?.[0].expression).toBe('"u".t > t');
  });

  it('keeps an index and a foreign key on their column when another one takes its name', () => {
    const initial: TableDefinition = {
      ...table([column('a'), column('b')], 'true'),
      indexes: [{ name: 'i', columns: ['b'], unique: false, indexType: 'BTREE', isPrimary: false }],
      foreignKeys: [foreignKey({ columns: ['b'], referencedTable: 'T', referencedColumns: ['a'] })]
    };
    const edited = { ...initial, columns: [column('b', 'a'), column('c', 'b')] };
    const { indexes, foreignKeys } = withRenamedReferences(edited, initial, 'main');
    expect(indexes[0].columns).toEqual(['c']);
    expect(foreignKeys?.[0]).toMatchObject({ columns: ['c'], referencedColumns: ['b'] });
  });

  it('leaves a foreign key to a table of the same name in another schema alone', () => {
    const initial: TableDefinition = {
      ...table([column('id'), column('other')], 'true'),
      foreignKeys: [foreignKey({ columns: ['other'], referencedSchema: 's2' })]
    };
    const edited = { ...initial, name: 'u', columns: [column('key', 'id'), column('other')] };
    expect(withRenamedReferences(edited, initial, 'main').foreignKeys).toEqual(initial.foreignKeys);
  });
});
