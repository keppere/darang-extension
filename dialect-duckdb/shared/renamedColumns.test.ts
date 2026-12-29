import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, TableDefinition } from '@shared/types/query.types';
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
});
