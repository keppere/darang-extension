import type { ForeignKeyDefinition, TableDefinition } from '@shared/types/query.types';
import { tokenize } from '@host/shared/sql';

/** Words an expression is built with. A column of such a name is always written in quotes. */
const RESERVED = new Set(
  'all and any array as between case cast collate distinct else end false in is like not null or some then true when'.split(
    ' '
  )
);

const quoteIdentifier = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** An expression of a table with its columns under their new names. `renamed` has the old names in lower case. */
function renameInExpression(
  expression: string,
  table: { name: string; newName: string },
  renamed: ReadonlyMap<string, string>
): string {
  const tokens = tokenize(expression, 'duckdb');
  const meaningful = tokens.filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  const name = (text: string | undefined) =>
    (text?.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : (text ?? '')).toLowerCase();
  return tokens
    .map(token => {
      if (token.value.startsWith("'") || RESERVED.has(token.value.toLowerCase()))
        return token.value;
      const ownName = name(token.value);
      const isTable = ownName === table.name.toLowerCase() && table.newName !== table.name;
      const newName = renamed.get(ownName);
      if (newName === undefined && !isTable) return token.value;
      const at = meaningful.indexOf(token);
      const [owner, before, after] = [at - 2, at - 1, at + 1].map(i => meaningful[i]?.value);
      if (isTable && after === '.' && before !== '.') return quoteIdentifier(table.newName);
      // `f(…)` is a function, `f := 1` and `{f: 1}` name a field, and in `DATE '…'`, `x::date` and `CAST(x AS date)` it is a type.
      const isOther = /^(?:\(|:|:=|'.*)$/s.test(after ?? '') || /^(?:::|as)$/i.test(before ?? '');
      // `s.f` is a field of the struct `s`, unless `s` is the table itself.
      const isField = before === '.' && name(owner) !== table.name.toLowerCase();
      return newName === undefined || isOther || isField ? token.value : quoteIdentifier(newName);
    })
    .join('');
}

/**
 * The definition with its renamed columns, and a new name of the table, carried into what mentions them: generated columns,
 * checks, expression indexes and a foreign key to the table itself. The editor changes the columns alone.
 */
export function withRenamedReferences(
  def: TableDefinition,
  initial: TableDefinition,
  schema?: string
): TableDefinition {
  const renamed = new Map(
    def.columns
      .filter(c => c.originalName && c.originalName !== c.name)
      .map(c => [c.originalName!.toLowerCase(), c.name])
  );
  if (renamed.size === 0 && def.name === initial.name) return def;
  const inText = (expression: string) =>
    renameInExpression(expression, { name: initial.name, newName: def.name }, renamed);
  // What the user did not touch has the old names, also when another column has one of them now.
  const inNames = (columns: string[], isUntouched: boolean) =>
    columns.map(c =>
      !isUntouched && def.columns.some(column => column.name === c)
        ? c
        : (renamed.get(c.toLowerCase()) ?? c)
    );
  const isSame = (a: string[] | undefined, b: string[]) => a?.join('\0') === b.join('\0');
  const isSelf = (fk: ForeignKeyDefinition) =>
    fk.referencedTable.toLowerCase() === initial.name.toLowerCase() &&
    (fk.referencedSchema ?? schema) === schema;
  return {
    ...def,
    columns: def.columns.map(c =>
      c.generationExpression ? { ...c, generationExpression: inText(c.generationExpression) } : c
    ),
    checks: def.checks?.map(c => ({ ...c, expression: inText(c.expression) })),
    indexes: def.indexes.map(index => {
      const before = initial.indexes.find(i => i.name === index.name);
      const isUntouched = isSame(before?.columns, index.columns);
      return {
        ...index,
        columns: index.columns.map((c, i) =>
          index.expressions?.[i] ? inText(c) : inNames([c], isUntouched)[0]
        )
      };
    }),
    foreignKeys: def.foreignKeys?.map(fk => {
      const isUntouched = (initial.foreignKeys ?? []).some(
        before =>
          before.referencedTable === fk.referencedTable &&
          isSame(before.columns, fk.columns) &&
          isSame(before.referencedColumns, fk.referencedColumns)
      );
      return {
        ...fk,
        columns: inNames(fk.columns, isUntouched),
        ...(isSelf(fk) && {
          referencedTable: def.name,
          referencedColumns: inNames(fk.referencedColumns, isUntouched)
        })
      };
    })
  };
}
