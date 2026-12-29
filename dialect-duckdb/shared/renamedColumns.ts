import type { TableDefinition } from '@shared/types/query.types';
import { tokenize } from '@host/shared/sql';

const quoteIdentifier = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** An expression of a table with its columns under their new names. `renamed` has the old names in lower case. */
function renameInExpression(
  expression: string,
  table: string,
  renamed: ReadonlyMap<string, string>
): string {
  const tokens = tokenize(expression, 'duckdb');
  const meaningful = tokens.filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  const name = (text: string | undefined) =>
    (text?.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : (text ?? '')).toLowerCase();
  return tokens
    .map(token => {
      const newName = token.value.startsWith("'") ? undefined : renamed.get(name(token.value));
      if (newName === undefined) return token.value;
      const at = meaningful.indexOf(token);
      const [owner, before, after] = [at - 2, at - 1, at + 1].map(i => meaningful[i]?.value);
      // `f(…)` is a function, and `s.f` a field of the struct `s`, unless `s` is the table itself.
      if (after === '(' || (before === '.' && name(owner) !== table.toLowerCase())) {
        return token.value;
      }
      return quoteIdentifier(newName);
    })
    .join('');
}

/**
 * The definition with its renamed columns, and a new name of the table, carried into what mentions them: generated columns,
 * checks, expression indexes and a foreign key to the table itself. The editor changes the columns alone.
 */
export function withRenamedReferences(
  def: TableDefinition,
  initial: TableDefinition
): TableDefinition {
  const renamed = new Map(
    def.columns
      .filter(c => c.originalName && c.originalName !== c.name)
      .map(c => [c.originalName!.toLowerCase(), c.name])
  );
  if (renamed.size === 0 && def.name === initial.name) return def;
  const inText = (expression: string) => renameInExpression(expression, initial.name, renamed);
  const inNames = (columns: string[]) =>
    columns.map(c =>
      def.columns.some(column => column.name === c) ? c : (renamed.get(c.toLowerCase()) ?? c)
    );
  return {
    ...def,
    columns: def.columns.map(c =>
      c.generationExpression ? { ...c, generationExpression: inText(c.generationExpression) } : c
    ),
    checks: def.checks?.map(c => ({ ...c, expression: inText(c.expression) })),
    indexes: def.indexes.map(index => ({
      ...index,
      columns: index.columns.map((c, i) => (index.expressions?.[i] ? inText(c) : inNames([c])[0]))
    })),
    foreignKeys: def.foreignKeys?.map(fk => ({
      ...fk,
      columns: inNames(fk.columns),
      ...(fk.referencedTable === initial.name
        ? { referencedTable: def.name, referencedColumns: inNames(fk.referencedColumns) }
        : {})
    }))
  };
}
