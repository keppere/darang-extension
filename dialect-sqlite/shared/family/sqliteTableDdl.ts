// ──────────────────────────────────────────────
// Unified SQLite/D1 table DDL builder & planner.
// Both the SQL preview (`buildSQLitePreviewSQL`) and the adapters (`SQLiteAdapter`, `D1Adapter`)
// call this module so the statements shown to the user are the statements that actually run.
// ──────────────────────────────────────────────

import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { buildIndexSql } from './sqliteIndexes';
import {
  expressionMentionsColumn,
  indexSqlMentionsColumn,
  injectSchemaQualifier,
  isSqliteConstantDefault,
  normalizeSqliteDefault,
  quoteSqliteIdent,
  quoteSqliteString,
  rewriteIndexSql
} from './sqliteTokens';
import { parseCreateTableDdl, type ParsedCreateTable } from './sqliteTableDdlParser';
import {
  buildFreshColumnDdl,
  buildFreshCreateTableSql,
  buildPatchedCreateTableSql,
  fkSignature,
  normalizeSqliteColType,
  qualifySqliteName
} from './sqliteTableRebuildDdl';

const q = quoteSqliteIdent;

export interface SqliteSchemaObject {
  name: string;
  sql: string;
}

export interface SqliteReferencingFk {
  table: string;
  fromColumns: string[];
  toColumns: string[];
  onDelete: string;
  onUpdate: string;
}

export interface SqliteLiveSchema {
  createTableSql?: string;
  indexes?: SqliteSchemaObject[];
  triggers?: SqliteSchemaObject[];
  views?: SqliteSchemaObject[];
  otherTriggers?: SqliteSchemaObject[];
  referencingFks?: SqliteReferencingFk[];
  autoIncrementSeq?: number | bigint;
  schema?: string;
  tempTableName?: string;
  canDisableForeignKeys?: boolean;
}

export type SqliteEditPlan =
  | { kind: 'noop'; statements: [] }
  | { kind: 'alter'; statements: string[] }
  | {
      kind: 'rebuild';
      preRenameStatements: string[];
      createTempStatement: string;
      copyStatement?: string;
      dropOldStatement: string;
      renameTempStatement: string;
      indexStatements: string[];
      triggerStatements: string[];
      sequenceStatements: string[];
      /**
       * The same change where foreign keys cannot be turned off: the rows wait in a second table while the table is made again
       * under its own name, so the keys that point to it hold again at the end of the transaction. All of it has to be one.
       */
      refillStatements: string[];
      previewStatements: string[];
      targetTableName: string;
      tempTableName: string;
      /** True when preRenameStatements renamed the table or any column (triggers must be re-read after them). */
      needsTriggerRefresh: boolean;
    };

/** Statements to create a new table and its non-primary indexes. */
export function createSqliteTableStatements(
  def: TableDefinition,
  opts: { schema?: string; ifNotExists?: boolean } = {}
): string[] {
  const createStmt = buildFreshCreateTableSql(def, opts);
  const indexStmts = (def.indexes ?? [])
    .filter(idx => !idx.isPrimary)
    .map(idx =>
      buildIndexSql(def.name, idx, { ifNotExists: opts.ifNotExists, schema: opts.schema })
    );
  return [createStmt, ...indexStmts];
}

function isSingleIntegerPkRowidAlias(col: ColumnDefinition, def: TableDefinition): boolean {
  const pkCount = def.columns.filter(c => c.isPrimaryKey).length;
  return (
    pkCount === 1 &&
    col.isPrimaryKey &&
    !def.withoutRowid &&
    /^INTEGER$/i.test((col.type ?? '').trim())
  );
}

function isColumnModelModified(
  newCol: ColumnDefinition,
  oldCol: ColumnDefinition,
  newDef: TableDefinition,
  oldDef: TableDefinition
): boolean {
  if (normalizeSqliteColType(newCol) !== normalizeSqliteColType(oldCol)) return true;
  if (Boolean(newCol.isPrimaryKey) !== Boolean(oldCol.isPrimaryKey)) return true;
  if (Boolean(newCol.isAutoIncrement) !== Boolean(oldCol.isAutoIncrement)) return true;

  const isRowidAlias =
    isSingleIntegerPkRowidAlias(oldCol, oldDef) && isSingleIntegerPkRowidAlias(newCol, newDef);
  if (Boolean(newCol.nullable) !== Boolean(oldCol.nullable)) {
    // SQLite reports notnull=0 on an implicit INTEGER PRIMARY KEY rowid alias, while callers often pass nullable:false.
    if (!(isRowidAlias && oldCol.nullable && !newCol.nullable)) return true;
  }

  if (normalizeSqliteDefault(newCol.defaultValue) !== normalizeSqliteDefault(oldCol.defaultValue)) {
    return true;
  }
  if (
    (newCol.collation ?? '').trim().toUpperCase() !== (oldCol.collation ?? '').trim().toUpperCase()
  ) {
    return true;
  }
  if (!newCol.isPrimaryKey && !oldCol.isPrimaryKey) {
    if (Boolean(newCol.isUnique) !== Boolean(oldCol.isUnique)) return true;
  }
  if (Boolean(newCol.isGenerated) !== Boolean(oldCol.isGenerated)) return true;
  if (newCol.isGenerated) {
    if ((newCol.generationExpression ?? '').trim() !== (oldCol.generationExpression ?? '').trim()) {
      return true;
    }
    if (
      (newCol.generationType ?? 'VIRTUAL').toUpperCase() !==
      (oldCol.generationType ?? 'VIRTUAL').toUpperCase()
    ) {
      return true;
    }
  }
  return false;
}

function indexKeyShape(idx: IndexDefinition): string {
  return JSON.stringify([
    idx.name,
    Boolean(idx.unique),
    idx.columns,
    idx.descending?.some(Boolean) ? idx.descending : null,
    idx.expressions?.some(Boolean) ? idx.expressions : null,
    (idx.predicate ?? '').trim() || null
  ]);
}

function remapIndexForRenames(idx: IndexDefinition, renames: Map<string, string>): IndexDefinition {
  if (renames.size === 0) return idx;
  const lower = new Map<string, string>();
  for (const [o, n] of renames) lower.set(o.toLowerCase(), n);
  return {
    ...idx,
    columns: idx.columns.map((c, i) =>
      idx.expressions?.[i] ? c : (lower.get(c.toLowerCase()) ?? c)
    )
  };
}

const withRenames = (liveSql: string | undefined, columnRenames: Map<string, string>) =>
  liveSql && rewriteIndexSql(liveSql, { columnRenames });

function indexUsesAnyColumn(
  idx: IndexDefinition,
  liveSql: string | undefined,
  cols: Set<string>
): boolean {
  for (const col of cols) {
    const colLower = col.toLowerCase();
    for (let i = 0; i < idx.columns.length; i++) {
      if (idx.expressions?.[i]) {
        if (expressionMentionsColumn(idx.columns[i], col)) return true;
      } else if (idx.columns[i].toLowerCase() === colLower) {
        return true;
      }
    }
    if (idx.predicate && expressionMentionsColumn(idx.predicate, col)) return true;
    if (liveSql && indexSqlMentionsColumn(liveSql, col)) return true;
  }
  return false;
}

function canNativeAddColumn(col: ColumnDefinition): boolean {
  if (col.isPrimaryKey || col.isUnique) return false;
  if (col.isGenerated) {
    return (
      (col.generationType ?? 'VIRTUAL').toUpperCase() !== 'STORED' &&
      !!col.generationExpression?.trim()
    );
  }
  const def = col.defaultValue?.trim() ?? '';
  if (def && !isSqliteConstantDefault(def)) return false;
  if (!col.nullable) {
    if (!def || /^NULL$/i.test(def)) return false;
  }
  return true;
}

function canNativeDropColumn(
  colName: string,
  oldDef: TableDefinition,
  parsed: ParsedCreateTable | null,
  remainingIndexes: Array<{ idx: IndexDefinition; liveSql?: string }>,
  droppedColSet: Set<string>,
  live?: SqliteLiveSchema
): boolean {
  const lower = colName.toLowerCase();
  const oldCol = oldDef.columns.find(c => c.name.toLowerCase() === lower);
  if (!oldCol) return false;
  if (oldCol.isPrimaryKey || oldCol.isUnique) return false;

  if (parsed) {
    const parsedCol = parsed.columns.find(c => c.name.toLowerCase() === lower);
    if (parsedCol?.isPrimaryKey || parsedCol?.isUnique) return false;
    // Inline REFERENCES on the dropped column blocks DROP COLUMN.
    if (parsedCol?.clauses.some(cl => cl.kind === 'references')) return false;
    // Table-level PK / UNIQUE / FK / CHECK referencing this column block DROP COLUMN.
    for (const c of parsed.constraints) {
      if (
        (c.kind === 'primary_key' || c.kind === 'unique') &&
        c.columns.some(x => x.name.toLowerCase() === lower)
      ) {
        return false;
      }
      if (c.kind === 'foreign_key' && c.columns.some(x => x.toLowerCase() === lower)) {
        return false;
      }
      if (c.kind === 'check' && expressionMentionsColumn(c.expression, colName)) {
        return false;
      }
    }
    // Another surviving column's inline CHECK or GENERATED expression mentioning this column.
    for (const other of parsed.columns) {
      if (other.name.toLowerCase() === lower || droppedColSet.has(other.name)) continue;
      for (const cl of other.clauses) {
        if (
          cl.kind === 'check' &&
          cl.checkExpression &&
          expressionMentionsColumn(cl.checkExpression, colName)
        ) {
          return false;
        }
        if (
          cl.kind === 'generated' &&
          cl.generationExpression &&
          expressionMentionsColumn(cl.generationExpression, colName)
        ) {
          return false;
        }
      }
    }
  } else {
    // Without live DDL, conservatively check the model's FKs, CHECKs, and generated columns.
    if ((oldDef.foreignKeys ?? []).some(fk => fk.columns.some(c => c.toLowerCase() === lower))) {
      return false;
    }
    if ((oldDef.checks ?? []).some(chk => expressionMentionsColumn(chk.expression, colName))) {
      return false;
    }
    for (const other of oldDef.columns) {
      if (other.name.toLowerCase() === lower || droppedColSet.has(other.name)) continue;
      if (
        other.isGenerated &&
        other.generationExpression &&
        expressionMentionsColumn(other.generationExpression, colName)
      ) {
        return false;
      }
    }
  }

  // Remaining standalone indexes must not reference the dropped column.
  for (const { idx, liveSql } of remainingIndexes) {
    if (indexUsesAnyColumn(idx, liveSql, new Set([colName]))) return false;
  }

  // Referencing foreign keys from other tables (or self) block DROP COLUMN.
  for (const fk of live?.referencingFks ?? []) {
    if (fk.toColumns.length === 0 || fk.toColumns.some(c => c.toLowerCase() === lower)) {
      return false;
    }
    if (
      fk.table.toLowerCase() === oldDef.name.toLowerCase() &&
      fk.fromColumns.some(c => c.toLowerCase() === lower)
    ) {
      return false;
    }
  }

  return true;
}

/** Produces cycle-safe `ALTER TABLE ... RENAME COLUMN` statements for a set of renames. */
function buildRenameColumnStatements(
  tableQual: string,
  renames: Array<{ oldName: string; newName: string }>,
  occupiedLower: Set<string>
): string[] {
  if (renames.length === 0) return [];
  const pending = new Map<string, { oldName: string; newName: string }>();
  const currentLower = new Set(occupiedLower);
  for (const r of renames) pending.set(r.oldName.toLowerCase(), r);

  const stmts: string[] = [];
  let tempIdx = 0;

  while (pending.size > 0) {
    let progressed = false;
    for (const [key, r] of pending) {
      const targetLower = r.newName.toLowerCase();
      // Safe if target is unused or is a case-only rename of itself.
      if (targetLower === key || !currentLower.has(targetLower)) {
        stmts.push(`ALTER TABLE ${tableQual} RENAME COLUMN ${q(r.oldName)} TO ${q(r.newName)}`);
        currentLower.delete(key);
        currentLower.add(targetLower);
        pending.delete(key);
        progressed = true;
      }
    }
    if (!progressed) {
      // Break a rename cycle (e.g. a <-> b) via a temporary column name.
      const [[key, r]] = pending.entries();
      let tmp = `__darang_col_${tempIdx++}`;
      while (currentLower.has(tmp.toLowerCase())) tmp = `__darang_col_${tempIdx++}`;
      stmts.push(`ALTER TABLE ${tableQual} RENAME COLUMN ${q(r.oldName)} TO ${q(tmp)}`);
      currentLower.delete(key);
      currentLower.add(tmp.toLowerCase());
      pending.delete(key);
      pending.set(tmp.toLowerCase(), { oldName: tmp, newName: r.newName });
    }
  }
  return stmts;
}

function fksEqual(
  oldFks: ForeignKeyDefinition[],
  newFks: ForeignKeyDefinition[],
  oldTableName: string,
  newTableName: string,
  renames: Map<string, string>,
  droppedColSet: Set<string>
): boolean {
  const lowerRenames = new Map<string, string>();
  for (const [o, n] of renames) lowerRenames.set(o.toLowerCase(), n);
  const renameCol = (c: string) => lowerRenames.get(c.toLowerCase()) ?? c;
  const droppedLower = new Set([...droppedColSet].map(c => c.toLowerCase()));

  const normalizeList = (list: ForeignKeyDefinition[]) =>
    list
      .filter(fk => fk.columns.length > 0 && fk.referencedTable)
      .map(fk => {
        const refSelf = fk.referencedTable.toLowerCase() === oldTableName.toLowerCase();
        return fkSignature(
          fk.columns.map(renameCol),
          refSelf ? newTableName : fk.referencedTable,
          refSelf ? fk.referencedColumns.map(renameCol) : fk.referencedColumns,
          fk.onUpdate,
          fk.onDelete
        );
      })
      .sort();

  // If any old FK used a dropped column, the FK set cannot stay unchanged on an ALTER path.
  if (oldFks.some(fk => fk.columns.some(c => droppedLower.has(c.toLowerCase())))) return false;

  const a = normalizeList(oldFks);
  const b = normalizeList(newFks);
  return a.length === b.length && a.every((sig, i) => sig === b[i]);
}

/**
 * The editor keeps the old column names in an index or foreign key until the user picks a column again, and then it has a
 * new name. When a new name is also the old name of another column (two names swapped), an edited list can mean either.
 */
function assertRenamesAreClear(
  newDef: TableDefinition,
  oldDef: TableDefinition,
  renames: Array<{ oldName: string; newName: string }>
): void {
  const kept = new Set(newDef.columns.map(c => (c.originalName ?? c.name).toLowerCase()));
  const oldNames = new Set(oldDef.columns.map(c => c.name.toLowerCase()));
  const reused = renames.find(({ newName }) => {
    const name = newName.toLowerCase();
    return oldNames.has(name) && !kept.has(name);
  });
  if (reused) {
    // Constraints, views and triggers that name the dropped column would go on with the values of the other one.
    throw new Error(
      `Column "${reused.oldName}" takes the name of the dropped column "${reused.newName}". ` +
        `Save without "${reused.newName}" first, then rename "${reused.oldName}".`
    );
  }
  const unclear = new Set(
    renames
      .filter(r => r.oldName.toLowerCase() !== r.newName.toLowerCase())
      .flatMap(r => (oldNames.has(r.newName.toLowerCase()) ? [r.newName.toLowerCase()] : []))
  );
  if (unclear.size === 0) return;

  const fkShape = (fk: ForeignKeyDefinition) =>
    fkSignature(fk.columns, fk.referencedTable, fk.referencedColumns, fk.onUpdate, fk.onDelete);
  const untouchedIndexes = new Set((oldDef.indexes ?? []).map(indexKeyShape));
  const untouchedFks = new Set((oldDef.foreignKeys ?? []).map(fkShape));
  const edited = [
    ...(newDef.indexes ?? []).filter(i => !i.isPrimary && !untouchedIndexes.has(indexKeyShape(i))),
    ...(newDef.foreignKeys ?? []).filter(fk => !untouchedFks.has(fkShape(fk)))
  ].find(item => item.columns.some(c => unclear.has(c.toLowerCase())));
  if (!edited) return;
  throw new Error(
    `"${edited.name}" was changed together with column names that swap places, so its columns are not clear. ` +
      `Save the new names first, then change "${edited.name}".`
  );
}

function checksEqual(
  oldChecks: CheckConstraintDefinition[],
  newChecks: CheckConstraintDefinition[]
): boolean {
  const norm = (list: CheckConstraintDefinition[]) =>
    list
      .filter(c => c.expression.trim() && c.enforced !== false)
      .map(c => JSON.stringify([(c.name || '').trim(), c.expression.trim()]))
      .sort();
  const a = norm(oldChecks);
  const b = norm(newChecks);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function tableHasAutoIncrement(def: TableDefinition): boolean {
  if (def.withoutRowid) return false;
  const pkCols = def.columns.filter(c => c.isPrimaryKey);
  return pkCols.length === 1 && pkCols[0].isAutoIncrement;
}

interface RebuildContext {
  newDef: TableDefinition;
  oldDef: TableDefinition;
  live: SqliteLiveSchema;
  schema?: string;
  parsed: ParsedCreateTable | null;
  newColByOrig: Map<string, ColumnDefinition>;
  droppedColSet: Set<string>;
  renamedCols: Array<{ oldName: string; newName: string }>;
  colRenames: Map<string, string>;
  modifiedOrigNames: Set<string>;
  tableRenamed: boolean;
  pkChanged: boolean;
  effectiveNewNonPk: Array<{
    idx: IndexDefinition;
    remapped: IndexDefinition;
    unchanged: boolean;
    liveSql?: string;
  }>;
}

function buildRebuildPlan(ctx: RebuildContext): Extract<SqliteEditPlan, { kind: 'rebuild' }> {
  const {
    newDef,
    oldDef,
    live,
    schema,
    parsed,
    newColByOrig,
    droppedColSet,
    renamedCols,
    colRenames,
    modifiedOrigNames,
    tableRenamed,
    pkChanged,
    effectiveNewNonPk
  } = ctx;

  const tempTableName = live.tempTableName ?? `__darang_new_${newDef.name}_<timestamp>`;
  const preRenameStatements: string[] = [];

  // Run non-colliding column renames and table rename natively before rebuild so SQLite rewrites
  // views, triggers, and child FKs automatically.
  const droppedLower = new Set([...droppedColSet].map(c => c.toLowerCase()));
  const canPreRenameCols = renamedCols.every(r => !droppedLower.has(r.newName.toLowerCase()));
  const preRenamedCols = new Set<string>();
  const oldQual = qualifySqliteName(oldDef.name, schema);

  if (canPreRenameCols && renamedCols.length > 0) {
    const occupied = new Set(oldDef.columns.map(c => c.name.toLowerCase()));
    preRenameStatements.push(...buildRenameColumnStatements(oldQual, renamedCols, occupied));
    for (const r of renamedCols) preRenamedCols.add(r.oldName);
  }
  if (tableRenamed) {
    preRenameStatements.push(`ALTER TABLE ${oldQual} RENAME TO ${q(newDef.name)}`);
  }

  const liveSourceName = tableRenamed ? newDef.name : oldDef.name;
  const liveSourceQual = qualifySqliteName(liveSourceName, schema);
  const tempQual = qualifySqliteName(tempTableName, schema);

  if (live.createTableSql && !parsed) {
    throw new Error(
      `The statement that made "${oldDef.name}" could not be read, so this change could lose parts of the table. ` +
        `Nothing was changed. Use ALTER TABLE in a query for it.`
    );
  }
  const createStatement = (tableName: string) =>
    parsed
      ? buildPatchedCreateTableSql({
          parsed,
          oldDef,
          newDef,
          tempTableName: tableName,
          schema,
          colRenames,
          modifiedOrigNames,
          pkChanged
        })
      : buildFreshCreateTableSql(newDef, { tableName, schema });
  const createTempStatement = createStatement(tempTableName);

  const copyPairs = oldDef.columns
    .map(oldCol => {
      const newCol = newColByOrig.get(oldCol.name);
      if (!newCol || newCol.isGenerated) return null;
      const selectCol = preRenamedCols.has(oldCol.name) ? newCol.name : oldCol.name;
      return { selectCol, insertCol: newCol.name };
    })
    .filter((p): p is { selectCol: string; insertCol: string } => p !== null);

  const copyRows = (from: string, into: string) =>
    copyPairs.length > 0
      ? // The table's own `ON CONFLICT REPLACE` or `IGNORE` would drop rows here without an error.
        `INSERT OR ABORT INTO ${into} (${copyPairs.map(p => q(p.insertCol)).join(', ')})\n` +
        `SELECT ${copyPairs.map(p => q(p.selectCol)).join(', ')} FROM ${from}`
      : undefined;
  const copyStatement = copyRows(liveSourceQual, tempQual);

  const dropOldStatement = `DROP TABLE ${liveSourceQual}`;
  const renameTempStatement = `ALTER TABLE ${tempQual} RENAME TO ${q(newDef.name)}`;

  const indexStatements = effectiveNewNonPk.map(({ remapped, unchanged, liveSql }) => {
    if (unchanged && liveSql) {
      return rewriteIndexSql(liveSql, {
        newTable: tableRenamed ? newDef.name : undefined,
        columnRenames: colRenames,
        schema
      });
    }
    return buildIndexSql(newDef.name, remapped, {
      schema,
      liveSql: withRenames(liveSql, colRenames)
    });
  });

  const triggerStatements = (live.triggers ?? []).map(t =>
    injectSchemaQualifier(t.sql, 'trigger', schema)
  );

  const sequenceStatements: string[] = [];
  if (live.autoIncrementSeq !== undefined && tableHasAutoIncrement(newDef)) {
    const seqTable = qualifySqliteName('sqlite_sequence', schema);
    const seqVal = String(live.autoIncrementSeq);
    const nameLit = quoteSqliteString(newDef.name);
    sequenceStatements.push(
      `UPDATE ${seqTable} SET seq = MAX(seq, ${seqVal}) WHERE name = ${nameLit}`,
      `INSERT INTO ${seqTable} (name, seq) SELECT ${nameLit}, ${seqVal} WHERE NOT EXISTS (SELECT 1 FROM ${seqTable} WHERE name = ${nameLit})`
    );
  }

  const refillStatement = copyRows(tempQual, liveSourceQual);
  const refillStatements = [
    'PRAGMA defer_foreign_keys = ON',
    ...preRenameStatements,
    ...(refillStatement
      ? [
          `CREATE TABLE ${tempQual} AS SELECT ${copyPairs.map(p => q(p.selectCol)).join(', ')} FROM ${liveSourceQual}`
        ]
      : []),
    dropOldStatement,
    createStatement(newDef.name),
    ...(refillStatement ? [refillStatement, `DROP TABLE ${tempQual}`] : []),
    ...indexStatements,
    ...triggerStatements,
    ...sequenceStatements
  ];

  const canToggleFk = live.canDisableForeignKeys !== false;
  const fkCheckPrefix = schema ? `${q(schema)}.` : '';
  const previewStatements: string[] = [
    ...(canToggleFk ? ['PRAGMA foreign_keys = OFF'] : []),
    'BEGIN TRANSACTION',
    ...preRenameStatements,
    createTempStatement,
    ...(copyStatement ? [copyStatement] : []),
    dropOldStatement,
    'PRAGMA legacy_alter_table = ON',
    renameTempStatement,
    'PRAGMA legacy_alter_table = OFF',
    ...indexStatements,
    ...triggerStatements,
    ...sequenceStatements,
    `PRAGMA ${fkCheckPrefix}foreign_key_check(${q(newDef.name)})`,
    'COMMIT',
    ...(canToggleFk ? ['PRAGMA foreign_keys = ON'] : [])
  ];

  return {
    kind: 'rebuild',
    preRenameStatements,
    createTempStatement,
    copyStatement,
    dropOldStatement,
    renameTempStatement,
    indexStatements,
    triggerStatements,
    sequenceStatements,
    refillStatements,
    previewStatements,
    targetTableName: newDef.name,
    tempTableName,
    needsTriggerRefresh: preRenameStatements.length > 0
  };
}

/** Plans the exact SQLite/D1 statements to migrate `oldDef` to `newDef` against `live`. */
export function planSqliteTableEdit(
  newDef: TableDefinition,
  oldDef: TableDefinition,
  live: SqliteLiveSchema = {}
): SqliteEditPlan {
  const schema = live.schema && live.schema !== 'main' ? live.schema : undefined;
  const parsed = live.createTableSql ? parseCreateTableDdl(live.createTableSql) : null;

  const oldColsByName = new Map(oldDef.columns.map(c => [c.name, c]));
  const newColByOrig = new Map(newDef.columns.map(c => [c.originalName ?? c.name, c]));

  const droppedCols = oldDef.columns.filter(c => !newColByOrig.has(c.name));
  const droppedColSet = new Set(droppedCols.map(c => c.name));
  const addedCols = newDef.columns.filter(c => !oldColsByName.has(c.originalName ?? c.name));

  const renamedCols: Array<{ oldName: string; newName: string }> = [];
  const colRenames = new Map<string, string>();
  const modifiedOrigNames = new Set<string>();

  for (const newCol of newDef.columns) {
    const orig = newCol.originalName ?? newCol.name;
    const oldCol = oldColsByName.get(orig);
    if (!oldCol) continue;
    if (newCol.name !== oldCol.name) {
      renamedCols.push({ oldName: oldCol.name, newName: newCol.name });
      colRenames.set(oldCol.name, newCol.name);
    }
    if (isColumnModelModified(newCol, oldCol, newDef, oldDef)) {
      modifiedOrigNames.add(orig);
    }
  }

  const survivingOldOrder = oldDef.columns.filter(c => newColByOrig.has(c.name)).map(c => c.name);
  const survivingNewOrder = newDef.columns
    .filter(c => oldColsByName.has(c.originalName ?? c.name))
    .map(c => c.originalName ?? c.name);
  const lastSurvivingIdx = newDef.columns.reduce(
    (last, c, i) => (oldColsByName.has(c.originalName ?? c.name) ? i : last),
    -1
  );
  const addedBeforeSurviving = newDef.columns.some(
    (c, i) => !oldColsByName.has(c.originalName ?? c.name) && i < lastSurvivingIdx
  );
  const columnsReordered =
    addedBeforeSurviving ||
    survivingOldOrder.length !== survivingNewOrder.length ||
    survivingOldOrder.some((name, i) => name !== survivingNewOrder[i]);

  const tableRenamed = newDef.name !== oldDef.name;
  const oldPkSet = new Set(oldDef.columns.filter(c => c.isPrimaryKey).map(c => c.name));
  const newPkSet = new Set(
    newDef.columns.filter(c => c.isPrimaryKey).map(c => c.originalName ?? c.name)
  );
  const pkChanged =
    oldPkSet.size !== newPkSet.size ||
    [...oldPkSet].some(k => !newPkSet.has(k)) ||
    tableHasAutoIncrement(oldDef) !== tableHasAutoIncrement(newDef);

  const optionsChanged =
    Boolean(oldDef.withoutRowid) !== Boolean(newDef.withoutRowid) ||
    Boolean(oldDef.strict) !== Boolean(newDef.strict);

  assertRenamesAreClear(newDef, oldDef, renamedCols);

  const fksChanged = !fksEqual(
    oldDef.foreignKeys ?? [],
    newDef.foreignKeys ?? [],
    oldDef.name,
    newDef.name,
    colRenames,
    droppedColSet
  );
  const checksChanged = !checksEqual(oldDef.checks ?? [], newDef.checks ?? []);

  const liveIndexSqlByName = new Map<string, string>();
  for (const idx of live.indexes ?? []) liveIndexSqlByName.set(idx.name, idx.sql);
  for (const idx of oldDef.indexes ?? []) {
    if (!idx.isPrimary && idx.createOptions && !liveIndexSqlByName.has(idx.name)) {
      liveIndexSqlByName.set(idx.name, idx.createOptions);
    }
  }

  const oldNonPk = (oldDef.indexes ?? []).filter(i => !i.isPrimary);
  const newNonPk = (newDef.indexes ?? []).filter(i => !i.isPrimary);
  const oldRemappedByName = new Map(
    oldNonPk.map(i => [i.name, remapIndexForRenames(i, colRenames)])
  );

  const effectiveNewNonPk: RebuildContext['effectiveNewNonPk'] = [];
  for (const idx of newNonPk) {
    const remapped = remapIndexForRenames(idx, colRenames);
    const oldRemapped = oldRemappedByName.get(idx.name);
    const unchanged =
      oldRemapped !== undefined && indexKeyShape(oldRemapped) === indexKeyShape(remapped);
    const liveSql = liveIndexSqlByName.get(idx.name);
    if (
      unchanged &&
      droppedColSet.size > 0 &&
      indexUsesAnyColumn(
        oldNonPk.find(o => o.name === idx.name)!,
        liveSql,
        droppedColSet
      )
    ) {
      continue;
    }
    effectiveNewNonPk.push({ idx, remapped, unchanged, liveSql });
  }

  const keptUnchangedNames = new Set(
    effectiveNewNonPk.filter(e => e.unchanged).map(e => e.idx.name)
  );
  const droppedIndexNames = oldNonPk.filter(i => !keptUnchangedNames.has(i.name)).map(i => i.name);
  const addedOrEditedIndexes = effectiveNewNonPk.filter(e => !e.unchanged);

  if (
    !tableRenamed &&
    droppedCols.length === 0 &&
    addedCols.length === 0 &&
    renamedCols.length === 0 &&
    modifiedOrigNames.size === 0 &&
    !columnsReordered &&
    !pkChanged &&
    !optionsChanged &&
    !fksChanged &&
    !checksChanged &&
    droppedIndexNames.length === 0 &&
    addedOrEditedIndexes.length === 0
  ) {
    return { kind: 'noop', statements: [] };
  }

  const remainingForDropCheck = effectiveNewNonPk.map(e => ({
    idx: e.remapped,
    liveSql: e.liveSql
  }));
  const canUseNativeAlter =
    modifiedOrigNames.size === 0 &&
    !columnsReordered &&
    !pkChanged &&
    !optionsChanged &&
    !fksChanged &&
    !checksChanged &&
    addedCols.every(canNativeAddColumn) &&
    droppedCols.every(c =>
      canNativeDropColumn(c.name, oldDef, parsed, remainingForDropCheck, droppedColSet, live)
    );

  if (canUseNativeAlter) {
    const oldQual = qualifySqliteName(oldDef.name, schema);
    const stmts: string[] = [];

    for (const idxName of droppedIndexNames) {
      stmts.push(`DROP INDEX ${qualifySqliteName(idxName, schema)}`);
    }
    for (const col of droppedCols) {
      stmts.push(`ALTER TABLE ${oldQual} DROP COLUMN ${q(col.name)}`);
    }
    const occupiedAfterDrop = new Set(
      oldDef.columns.filter(c => !droppedColSet.has(c.name)).map(c => c.name.toLowerCase())
    );
    stmts.push(...buildRenameColumnStatements(oldQual, renamedCols, occupiedAfterDrop));
    for (const col of addedCols) {
      stmts.push(
        `ALTER TABLE ${oldQual} ADD COLUMN ${buildFreshColumnDdl(col, {
          inlinePrimaryKey: false,
          withoutRowid: !!newDef.withoutRowid
        })}`
      );
    }
    if (tableRenamed) {
      stmts.push(`ALTER TABLE ${oldQual} RENAME TO ${q(newDef.name)}`);
    }
    for (const { remapped, liveSql } of addedOrEditedIndexes) {
      stmts.push(
        buildIndexSql(newDef.name, remapped, { schema, liveSql: withRenames(liveSql, colRenames) })
      );
    }

    return { kind: 'alter', statements: stmts };
  }

  return buildRebuildPlan({
    newDef,
    oldDef,
    live,
    schema,
    parsed,
    newColByOrig,
    droppedColSet,
    renamedCols,
    colRenames,
    modifiedOrigNames,
    tableRenamed,
    pkChanged,
    effectiveNewNonPk
  });
}
