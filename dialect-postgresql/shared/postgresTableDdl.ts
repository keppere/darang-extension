import type {
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import {
  columnSql,
  columnTypeChange,
  defaultSql,
  quoteIdent as q,
  quoteText
} from './postgresColumnDdl';
import { stripPostgresDefaultCast } from './postgresDefaultValue';

// The statements of a table save. The SQL Code tab shows them and the adapter runs them, so what the user reads is what the
// server gets: a clause added here reaches both.

const DEFAULT_SCHEMA = 'public';

const usableForeignKeys = (def: TableDefinition) =>
  (def.foreignKeys ?? []).filter(
    fk => fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0
  );
const usableChecks = (def: TableDefinition) =>
  (def.checks ?? []).filter(check => check.expression.trim());
const usableExclusions = (def: TableDefinition) =>
  (def.exclusions ?? []).filter(exclusion => exclusion.definition.trim());
const usableIndexes = (def: TableDefinition) =>
  (def.indexes ?? []).filter(idx => !idx.isPrimary && idx.name.trim() && idx.columns.length > 0);

function foreignKeySql(fk: ForeignKeyDefinition, schema: string): string {
  const target = `${q(fk.referencedSchema || schema)}.${q(fk.referencedTable)}`;
  // NO ACTION is PostgreSQL's default.
  const action = (event: string, rule?: string) =>
    rule && rule !== 'NO ACTION' ? ` ON ${event} ${rule}` : '';
  return (
    `CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fk.columns.map(q).join(', ')}) ` +
    `REFERENCES ${target} (${fk.referencedColumns.map(q).join(', ')})` +
    action('UPDATE', fk.onUpdate) +
    action('DELETE', fk.onDelete)
  );
}
const checkSql = (check: { name: string; expression: string }) =>
  `CONSTRAINT ${q(check.name)} CHECK (${check.expression})`;
const exclusionSql = (exclusion: { name: string; definition: string }) =>
  `CONSTRAINT ${q(exclusion.name)} EXCLUDE ${exclusion.definition}`;
const primaryKeySql = (columns: ColumnDefinition[]) =>
  `PRIMARY KEY (${columns.map(c => q(c.name)).join(', ')})`;

function createIndexSql(idx: IndexDefinition, table: string): string {
  const columns = idx.columns.map(
    (c, i) => `${idx.expressions?.[i] ? `(${c})` : q(c)}${idx.descending?.[i] ? ' DESC' : ''}`
  );
  const method =
    idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType.toLowerCase()}` : '';
  const include = idx.includeColumns?.length
    ? ` INCLUDE (${idx.includeColumns.map(q).join(', ')})`
    : '';
  const predicate = idx.predicate?.trim() ? ` WHERE ${idx.predicate.trim()}` : '';
  return `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${q(idx.name)} ON ${table}${method} (${columns.join(', ')})${include}${predicate}`;
}

/** The parts of an index that only a new index can change, in one form for the editor's and the catalog's shape. */
function indexShape(idx: IndexDefinition): string {
  return JSON.stringify([
    idx.unique,
    idx.indexType ?? 'BTREE',
    idx.columns,
    idx.columns.map((_, i) => !!idx.expressions?.[i]),
    idx.columns.map((_, i) => !!idx.descending?.[i]),
    idx.includeColumns ?? [],
    withoutOuterParens(idx.predicate?.trim() ?? '')
  ]);
}

/** `(a > 0)`, as the catalog writes a predicate, is `a > 0`. */
function withoutOuterParens(expression: string): string {
  if (!expression.startsWith('(')) return expression;
  let depth = 0;
  let isInText = false;
  for (let i = 0; i < expression.length; i++) {
    if (expression[i] === "'") isInText = !isInText;
    if (isInText) continue;
    if (expression[i] === '(') depth++;
    if (expression[i] === ')' && --depth === 0) {
      return i === expression.length - 1 ? expression.slice(1, -1).trim() : expression;
    }
  }
  return expression;
}

const commentSql = (target: string, comment: string) =>
  `COMMENT ON ${target} IS ${comment ? quoteText(comment) : 'NULL'}`;

/** The statements that create the table, in the order they run. */
export function createTableStatements(def: TableDefinition, schema = DEFAULT_SCHEMA): string[] {
  const table = `${q(schema)}.${q(def.name)}`;
  const pkCols = def.columns.filter(c => c.isPrimaryKey);
  const lines = [
    ...def.columns.map(columnSql),
    ...(pkCols.length > 0 ? [primaryKeySql(pkCols)] : []),
    ...usableForeignKeys(def).map(fk => foreignKeySql(fk, schema)),
    ...usableChecks(def).map(checkSql),
    ...usableExclusions(def).map(exclusionSql)
  ];
  const partitionBy = def.partitionBy?.trim();
  return [
    `CREATE TABLE ${table} (\n${lines.map(line => `  ${line}`).join(',\n')}\n)${partitionBy ? ` PARTITION BY ${partitionBy}` : ''}`,
    ...usableIndexes(def).map(idx => createIndexSql(idx, table)),
    ...(def.comment ? [commentSql(`TABLE ${table}`, def.comment)] : []),
    ...def.columns.flatMap(col =>
      col.comment ? [commentSql(`COLUMN ${table}.${q(col.name)}`, col.comment)] : []
    )
  ];
}

/** `ALTER COLUMN` clauses for a column both tables have. */
function changedColumnClauses(old: ColumnDefinition, col: ColumnDefinition): string[] {
  // PostgreSQL rejects ALTER COLUMN TYPE / SET DEFAULT / SET NOT NULL on a generated or identity
  // column. It is left alone, so an unrelated change elsewhere in the table can still be saved.
  if (old.isGenerated || col.isGenerated || old.identity || col.identity) return [];
  const clauses: string[] = [];
  const alter = `ALTER COLUMN ${q(col.name)}`;

  const oldDefault = old.defaultValue ? stripPostgresDefaultCast(old.defaultValue) : '';
  const newDefault = col.defaultValue ?? '';
  const typeChange = columnTypeChange(col.name, old, col);
  // USING converts the rows, not the default: that one is dropped first and set again in the new type.
  const isDefaultInTheWay = !!typeChange?.isExplicitCast && !!old.defaultValue;
  const isDefaultChanged = !col.isAutoIncrement && oldDefault !== newDefault;
  if (isDefaultInTheWay || (isDefaultChanged && !newDefault)) clauses.push(`${alter} DROP DEFAULT`);
  if (typeChange) clauses.push(typeChange.sql);
  if (old.nullable !== col.nullable) {
    clauses.push(`${alter} ${col.nullable ? 'DROP' : 'SET'} NOT NULL`);
  }
  if (newDefault && (isDefaultInTheWay || isDefaultChanged)) {
    clauses.push(`${alter} SET DEFAULT ${defaultSql(newDefault, col)}`);
  }
  return clauses;
}

/** What to drop and what to add so that the named objects of `before` become those of `after`. */
function changesByName<T extends { name: string }>(
  before: T[],
  after: T[],
  shape: (item: T) => string
): { dropped: T[]; added: T[] } {
  const isIn = (list: T[], item: T) =>
    list.some(other => other.name === item.name && shape(other) === shape(item));
  return {
    dropped: before.filter(item => !isIn(after, item)),
    added: after.filter(item => !isIn(before, item))
  };
}

function constraintClauses(
  old: TableDefinition,
  def: TableDefinition,
  schema: string,
  primaryKeyName: string
): { drop: string[]; add: string[] } {
  const oldPk = old.columns.filter(c => c.isPrimaryKey);
  const newPk = def.columns.filter(c => c.isPrimaryKey);
  // A renamed column stays in its key. Making the key again would fail while another table refers to it.
  const columnNames = (columns: ColumnDefinition[]) =>
    JSON.stringify(columns.map(c => c.originalName ?? c.name).sort());
  const isPkChanged = columnNames(oldPk) !== columnNames(newPk);

  const foreignKeys = changesByName(usableForeignKeys(old), usableForeignKeys(def), fk =>
    foreignKeySql(fk, schema)
  );
  const checks = changesByName(old.checks ?? [], usableChecks(def), checkSql);
  const exclusions = changesByName(old.exclusions ?? [], usableExclusions(def), exclusionSql);
  const dropped = [...foreignKeys.dropped, ...checks.dropped, ...exclusions.dropped];
  return {
    drop: [
      ...(isPkChanged && oldPk.length > 0 ? [primaryKeyName] : []),
      ...dropped.map(constraint => constraint.name)
    ].map(name => `DROP CONSTRAINT ${q(name)}`),
    add: [
      ...(isPkChanged && newPk.length > 0 ? [primaryKeySql(newPk)] : []),
      ...foreignKeys.added.map(fk => foreignKeySql(fk, schema)),
      ...checks.added.map(checkSql),
      ...exclusions.added.map(exclusionSql)
    ].map(constraint => `ADD ${constraint}`)
  };
}

/** The index of the primary key, also where the table gave the constraint a name of its own. */
function primaryKeyIndexName(def: TableDefinition): string | undefined {
  const key = JSON.stringify(def.columns.flatMap(c => (c.isPrimaryKey ? [c.name] : [])).sort());
  const isKey = (i: IndexDefinition) =>
    i.unique && !i.predicate && JSON.stringify([...i.columns].sort()) === key;
  return (def.indexes?.find(i => i.isPrimary) ?? def.indexes?.find(isKey))?.name;
}

export interface EditTableContext {
  schema?: string;
  /** The name of the primary key constraint, when it is known. */
  primaryKeyName?: string;
}

/** The statements that turn the table `old` into `def`, in the order they run. None when nothing changed. */
export function editTableStatements(
  def: TableDefinition,
  old: TableDefinition,
  { schema = DEFAULT_SCHEMA, primaryKeyName }: EditTableContext = {}
): string[] {
  const table = `${q(schema)}.${q(old.name)}`;
  const statements: string[] = [];

  const kept = new Set(def.columns.map(c => c.originalName ?? c.name));
  const dropColumns = old.columns
    .filter(c => !kept.has(c.name))
    .map(c => `DROP COLUMN ${q(c.name)}`);

  // The old columns by the name they have once the renames ran.
  const oldColumns = new Map(old.columns.map(c => [c.name, c]));
  for (const col of def.columns) {
    const originalName = col.originalName ?? col.name;
    const oldCol = oldColumns.get(originalName);
    if (originalName === col.name || !oldCol) continue;
    statements.push(`ALTER TABLE ${table} RENAME COLUMN ${q(originalName)} TO ${q(col.name)}`);
    oldColumns.set(col.name, { ...oldCol, name: col.name });
    oldColumns.delete(originalName);
  }

  const alterColumns: string[] = [];
  const addColumns: string[] = [];
  for (const col of def.columns) {
    const oldCol = oldColumns.get(col.name);
    if (oldCol) alterColumns.push(...changedColumnClauses(oldCol, col));
    else addColumns.push(`ADD COLUMN ${columnSql(col)}`);
  }

  const constraints = constraintClauses(
    old,
    def,
    schema,
    primaryKeyName ?? primaryKeyIndexName(old) ?? `${old.name}_pkey`
  );
  const clauses = [
    ...constraints.drop,
    ...dropColumns,
    ...alterColumns,
    ...addColumns,
    ...constraints.add
  ];
  if (clauses.length > 0) statements.push(`ALTER TABLE ${table}\n  ${clauses.join(',\n  ')}`);

  const indexes = changesByName(usableIndexes(old), usableIndexes(def), indexShape);
  statements.push(
    ...indexes.dropped.map(idx => `DROP INDEX IF EXISTS ${q(schema)}.${q(idx.name)}`),
    ...indexes.added.map(idx => createIndexSql(idx, table))
  );

  if (def.comment !== undefined && def.comment !== (old.comment ?? '')) {
    statements.push(commentSql(`TABLE ${table}`, def.comment));
  }
  for (const col of def.columns) {
    if (col.comment !== undefined && col.comment !== (oldColumns.get(col.name)?.comment ?? '')) {
      statements.push(commentSql(`COLUMN ${table}.${q(col.name)}`, col.comment));
    }
  }

  if (old.name !== def.name) statements.push(`ALTER TABLE ${table} RENAME TO ${q(def.name)}`);
  return statements;
}
