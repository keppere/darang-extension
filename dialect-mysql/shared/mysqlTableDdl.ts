import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { columnSql, isPeriodColumn, quoteIdent as q, quoteText } from './mysqlColumnDdl';

// The statements of a table save. The SQL Code tab shows them and the adapter runs them, so what the user reads is what the
// server gets: a clause added here reaches both.

export interface MysqlDdlOptions {
  isMariaDB: boolean;
}

const usableIndexes = (def: TableDefinition) =>
  (def.indexes ?? []).filter(idx => !idx.isPrimary && idx.name.trim() && idx.columns.length > 0);
const usableForeignKeys = (def: TableDefinition) =>
  (def.foreignKeys ?? []).filter(
    fk => fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0
  );
const usableChecks = (def: TableDefinition) =>
  (def.checks ?? []).filter(check => check.expression.trim());

/** `UNIQUE`-flagged columns that need a key of their own: no index of the definition covers them yet. */
function columnsNeedingUniqueKey(def: TableDefinition): ColumnDefinition[] {
  const covered = new Set(
    usableIndexes(def)
      .filter(i => i.unique && i.columns.length === 1)
      .map(i => i.columns[0])
  );
  return def.columns.filter(c => c.isUnique && !c.isPrimaryKey && !covered.has(c.name));
}

/** `` `title`(16), (lower(`email`)) DESC `` */
function indexColumnsSql(idx: IndexDefinition): string {
  return idx.columns
    .map((column, i) => {
      // The catalog gives a SPATIAL index a prefix length that no statement may repeat.
      const prefix = idx.indexType === 'SPATIAL' ? undefined : idx.prefixLengths?.[i];
      const key = idx.expressions?.[i]
        ? `(${column})`
        : `${q(column)}${prefix ? `(${prefix})` : ''}`;
      return `${key}${idx.descending?.[i] ? ' DESC' : ''}`;
    })
    .join(', ');
}

function indexSql(idx: IndexDefinition, form: 'KEY' | 'INDEX', engine?: string): string {
  // FULLTEXT and SPATIAL are prefixes of their own, not a `USING` algorithm.
  const isOwnKind = idx.indexType === 'FULLTEXT' || idx.indexType === 'SPATIAL';
  const kind = isOwnKind ? `${idx.indexType} ` : idx.unique ? 'UNIQUE ' : '';
  // MEMORY is the engine whose indexes are HASH unless they say otherwise.
  const isBtreeSaid = idx.indexType === 'BTREE' && engine?.toUpperCase() === 'MEMORY';
  const using = idx.indexType === 'HASH' ? ' USING HASH' : isBtreeSaid ? ' USING BTREE' : '';
  const options =
    idx.indexType === 'FULLTEXT'
      ? idx.createOptions
      : idx.createOptions?.replace(/WITH PARSER `[^`]+`\s*/, '');
  return `${kind}${form} ${q(idx.name)} (${indexColumnsSql(idx)})${using}${options ? ` ${options}` : ''}`;
}

/** The key in its own order and with its prefix lengths, as long as it still has the same columns. */
function primaryKeySql(def: TableDefinition): string {
  const names = def.columns.filter(c => c.isPrimaryKey).map(c => c.name);
  const known = def.indexes?.find(
    i => i.isPrimary && i.columns.length === names.length && i.columns.every(c => names.includes(c))
  );
  return `PRIMARY KEY (${known ? indexColumnsSql(known) : names.map(q).join(', ')})`;
}

function foreignKeySql(fk: ForeignKeyDefinition): string {
  const schema = fk.referencedSchema ? `${q(fk.referencedSchema)}.` : '';
  return (
    `CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fk.columns.map(q).join(', ')}) ` +
    `REFERENCES ${schema}${q(fk.referencedTable)} (${fk.referencedColumns.map(q).join(', ')})` +
    (fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '') +
    (fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '')
  );
}

const checkSql = (check: CheckConstraintDefinition, isMariaDB: boolean) =>
  `CONSTRAINT ${q(check.name)} CHECK (${check.expression})${!isMariaDB && check.enforced === false ? ' NOT ENFORCED' : ''}`;

/** The statement that creates the table, with the options it has at the end. */
export function createTableStatement(def: TableDefinition, { isMariaDB }: MysqlDdlOptions): string {
  const periodStart = def.columns.find(c => isPeriodColumn(c, 'START'));
  const periodEnd = def.columns.find(c => isPeriodColumn(c, 'END'));
  const lines = [
    ...def.columns.map(col => columnSql(col, isMariaDB)),
    ...(def.columns.some(c => c.isPrimaryKey) ? [primaryKeySql(def)] : []),
    ...columnsNeedingUniqueKey(def).map(c => `UNIQUE KEY ${q(`uq_${c.name}`)} (${q(c.name)})`),
    ...usableIndexes(def).map(idx => indexSql(idx, 'KEY', def.engine)),
    ...usableForeignKeys(def).map(foreignKeySql),
    ...usableChecks(def).map(check => checkSql(check, isMariaDB)),
    ...(periodStart && periodEnd
      ? [`PERIOD FOR SYSTEM_TIME (${q(periodStart.name)}, ${q(periodEnd.name)})`]
      : [])
  ];
  const options = [
    def.engine && `ENGINE=${def.engine}`,
    def.charset && `DEFAULT CHARSET=${def.charset}`,
    def.collation && `COLLATE=${def.collation}`,
    def.comment && `COMMENT=${quoteText(def.comment)}`,
    def.autoIncrementStart && `AUTO_INCREMENT=${def.autoIncrementStart}`,
    def.rowFormat && `ROW_FORMAT=${def.rowFormat}`,
    def.tableOptions
  ].filter(Boolean);
  const body = lines.map(line => `  ${line}`).join(',\n');
  return `CREATE TABLE ${q(def.name)} (\n${body}\n)${options.length ? `\n${options.join(' ')}` : ''}`;
}

/** The columns that have to move so that the others can stay: all but the longest run already in order. */
function movedColumns(def: TableDefinition, old: TableDefinition): Set<ColumnDefinition> {
  const oldIndex = new Map(old.columns.map((c, i) => [c.name, i]));
  const kept = def.columns.flatMap(col => {
    const at = oldIndex.get(col.originalName ?? col.name);
    return at === undefined ? [] : [{ col, at }];
  });
  const runs: { length: number; previous: number }[] = [];
  let last = -1;
  kept.forEach(({ at }, i) => {
    const run = { length: 1, previous: -1 };
    for (let j = 0; j < i; j++) {
      if (kept[j].at < at && runs[j].length >= run.length) {
        run.length = runs[j].length + 1;
        run.previous = j;
      }
    }
    runs.push(run);
    if (last === -1 || run.length >= runs[last].length) last = i;
  });
  const moved = new Set(kept.map(k => k.col));
  for (let i = last; i !== -1; i = runs[i].previous) moved.delete(kept[i].col);
  return moved;
}

/**
 * The column with what the editor has no field for. A definition that lacks it (an older draft, one the assistant wrote) does
 * not know about it, and does not ask to remove it.
 */
function withKeptAttributes(col: ColumnDefinition, old: ColumnDefinition): ColumnDefinition {
  const attributes = col.attributes ?? old.attributes;
  // The CHECK of a MariaDB column names the column itself.
  const renamed = attributes?.replace(/'(?:[^'\\]|''|\\.)*'|`(?:[^`]|``)+`/gs, token =>
    token === q(old.name) ? q(col.name) : token
  );
  return { ...col, onUpdate: col.onUpdate ?? old.onUpdate, attributes: renamed };
}

function columnClauses(
  def: TableDefinition,
  old: TableDefinition,
  { isMariaDB }: MysqlDdlOptions
): string[] {
  const oldColumns = new Map(old.columns.map(c => [c.name, c]));
  const kept = new Set(def.columns.map(c => c.originalName ?? c.name));
  const moved = movedColumns(def, old);
  // With the collation always said, so that a column which has the one of its table compares the same either way.
  const comparable = (col: ColumnDefinition, table: TableDefinition) =>
    columnSql({ ...col, collation: col.collation || table.collation }, isMariaDB);
  const isTableCollation = (collation?: string) =>
    collation === old.collation && collation === def.collation;

  const clauses = old.columns.filter(c => !kept.has(c.name)).map(c => `DROP COLUMN ${q(c.name)}`);
  def.columns.forEach((formColumn, i) => {
    const oldCol = oldColumns.get(formColumn.originalName ?? formColumn.name);
    const position = i === 0 ? ' FIRST' : ` AFTER ${q(def.columns[i - 1].name)}`;
    if (!oldCol) {
      clauses.push(`ADD COLUMN ${columnSql(formColumn, isMariaDB)}${position}`);
      return;
    }
    const col = withKeptAttributes(formColumn, oldCol);
    const isMoved = moved.has(formColumn);
    if (!isMoved && comparable(col, def) === comparable(oldCol, old)) return;
    const verb = oldCol.name === col.name ? 'MODIFY COLUMN' : `CHANGE COLUMN ${q(oldCol.name)}`;
    const collation = isTableCollation(col.collation) ? undefined : col.collation;
    clauses.push(
      `${verb} ${columnSql({ ...col, collation }, isMariaDB)}${isMoved ? position : ''}`
    );
  });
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

/** Both tables with their keys written in the new column names: a renamed column stays in its keys. */
function withNewColumnNames(def: TableDefinition, old: TableDefinition) {
  const present = new Set(def.columns.map(c => c.name));
  const renames = new Map(def.columns.map(c => [c.originalName ?? c.name, c.name]));
  const nameNow = (column: string) =>
    present.has(column) ? column : (renames.get(column) ?? column);
  const oldIndexes = new Map((old.indexes ?? []).map(i => [i.name, i]));

  const index = (idx: IndexDefinition): IndexDefinition => ({
    ...idx,
    columns: idx.columns.map((c, i) => (idx.expressions?.[i] ? c : nameNow(c))),
    createOptions: idx.createOptions ?? oldIndexes.get(idx.name)?.createOptions
  });
  const foreignKey = (fk: ForeignKeyDefinition): ForeignKeyDefinition => ({
    ...fk,
    columns: fk.columns.map(nameNow),
    referencedColumns:
      fk.referencedTable === old.name && !fk.referencedSchema
        ? fk.referencedColumns.map(nameNow)
        : fk.referencedColumns
  });
  const rename = (table: TableDefinition): TableDefinition => ({
    ...table,
    indexes: table.indexes?.map(index),
    foreignKeys: table.foreignKeys?.map(foreignKey)
  });
  return { def: rename(def), old: rename(old) };
}

function primaryKeyClauses(def: TableDefinition, old: TableDefinition): string[] {
  const keyOf = (table: TableDefinition) =>
    table.columns.filter(c => c.isPrimaryKey).map(c => c.originalName ?? c.name);
  const before = keyOf(old);
  const after = keyOf(def);
  if (JSON.stringify([...before].sort()) === JSON.stringify([...after].sort())) return [];
  return [
    ...(before.length > 0 ? ['DROP PRIMARY KEY'] : []),
    ...(after.length > 0 ? [`ADD ${primaryKeySql(def)}`] : [])
  ];
}

function optionClauses(def: TableDefinition, old: TableDefinition): string[] {
  const clauses: string[] = [];
  // The form shows InnoDB, utf8mb4 and DYNAMIC where the table did not say.
  if (def.engine && def.engine !== (old.engine ?? 'InnoDB')) clauses.push(`ENGINE=${def.engine}`);
  if (def.charset && def.charset !== (old.charset ?? 'utf8mb4'))
    clauses.push(`DEFAULT CHARSET=${def.charset}`);
  if (def.collation && def.collation !== old.collation) clauses.push(`COLLATE=${def.collation}`);
  if ((def.comment ?? '') !== (old.comment ?? '')) {
    clauses.push(`COMMENT=${quoteText(def.comment ?? '')}`);
  }
  if (def.autoIncrementStart && def.autoIncrementStart !== old.autoIncrementStart) {
    clauses.push(`AUTO_INCREMENT=${def.autoIncrementStart}`);
  }
  if (def.rowFormat && def.rowFormat !== (old.rowFormat ?? 'DYNAMIC')) {
    clauses.push(`ROW_FORMAT=${def.rowFormat}`);
  }
  return clauses;
}

/** The statements that turn the table `before` into `after`, in the order they run. None when nothing changed. */
export function editTableStatements(
  after: TableDefinition,
  before: TableDefinition,
  options: MysqlDdlOptions
): string[] {
  const { def, old } = withNewColumnNames(after, before);
  const indexes = changesByName(usableIndexes(old), usableIndexes(def), idx =>
    indexSql(idx, 'INDEX')
  );
  const foreignKeys = changesByName(usableForeignKeys(old), usableForeignKeys(def), foreignKeySql);
  const checks = changesByName(usableChecks(old), usableChecks(def), check =>
    checkSql(check, options.isMariaDB)
  );
  // The server refuses to drop a foreign key and add one of the same name in one statement.
  const isRebuilt = (fk: ForeignKeyDefinition) => foreignKeys.added.some(a => a.name === fk.name);
  const dropForeignKey = (fk: ForeignKeyDefinition) => `DROP FOREIGN KEY ${q(fk.name)}`;

  const clauses = [
    ...columnClauses(def, old, options),
    ...primaryKeyClauses(def, old),
    ...indexes.dropped.map(idx => `DROP INDEX ${q(idx.name)}`),
    ...indexes.added.map(idx => `ADD ${indexSql(idx, 'INDEX', def.engine)}`),
    ...foreignKeys.dropped.filter(fk => !isRebuilt(fk)).map(dropForeignKey),
    ...foreignKeys.added.map(fk => `ADD ${foreignKeySql(fk)}`),
    ...checks.dropped.map(check => `DROP CONSTRAINT ${q(check.name)}`),
    ...checks.added.map(check => `ADD ${checkSql(check, options.isMariaDB)}`),
    ...(old.name !== def.name ? [`RENAME TO ${q(def.name)}`] : []),
    ...optionClauses(def, old)
  ];
  return [foreignKeys.dropped.filter(isRebuilt).map(dropForeignKey), clauses]
    .filter(list => list.length > 0)
    .map(list => `ALTER TABLE ${q(old.name)}\n  ${list.join(',\n  ')}`);
}
