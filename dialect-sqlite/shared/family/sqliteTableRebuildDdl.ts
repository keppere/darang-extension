// ──────────────────────────────────────────────
// SQLite CREATE TABLE DDL builder & live-DDL patcher.
// Keeps untouched columns and constraints character for character so clauses outside the editor
// model (UNIQUE, inline CHECK, DEFERRABLE, ON CONFLICT, typeless columns, PK order) survive rebuilds.
// ──────────────────────────────────────────────

import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  TableDefinition
} from '@shared/types/query.types';
import {
  applySpanEdits,
  formatSqliteDefault,
  normalizeSqliteDefault,
  quoteSqliteIdent,
  rewriteExprIdentifiers
} from './sqliteTokens';
import type {
  ParsedColumnClause,
  ParsedColumnEntry,
  ParsedCreateTable,
  ParsedForeignKeySpec,
  ParsedTableConstraint
} from './sqliteTableDdlParser';

const q = quoteSqliteIdent;

export function qualifySqliteName(name: string, schema?: string): string {
  return schema && schema !== 'main' ? `${q(schema)}.${q(name)}` : q(name);
}

export function normalizeSqliteColType(col: Pick<ColumnDefinition, 'type' | 'length'>): string {
  const raw = (col.type ?? '').trim();
  if (!raw) return '';
  const withLen = col.length && !raw.includes('(') ? `${raw}(${col.length.trim()})` : raw;
  return withLen
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*\)\s*/g, ')')
    .toUpperCase();
}

export function formatSqliteColType(col: Pick<ColumnDefinition, 'type' | 'length'>): string {
  const raw = (col.type ?? '').trim();
  if (!raw) return '';
  return col.length && !raw.includes('(') ? `${raw}(${col.length.trim()})` : raw;
}

export function formatCollationName(collation: string): string {
  const trimmed = collation.trim();
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed) ? trimmed : q(trimmed);
}

/** Builds a fresh SQLite column definition from the editor model (preserves typeless columns). */
export function buildFreshColumnDdl(
  col: ColumnDefinition,
  opts: { inlinePrimaryKey?: boolean; withoutRowid?: boolean } = {}
): string {
  const emitInlinePk = (opts.inlinePrimaryKey ?? true) && col.isPrimaryKey;
  const typeWithLen = formatSqliteColType(col);
  const parts: string[] = [typeWithLen ? `${q(col.name)} ${typeWithLen}` : q(col.name)];

  if (col.collation?.trim()) {
    parts.push(`COLLATE ${formatCollationName(col.collation)}`);
  }

  if (col.isGenerated && col.generationExpression?.trim()) {
    parts.push(
      `GENERATED ALWAYS AS (${col.generationExpression.trim()}) ${col.generationType || 'VIRTUAL'}`
    );
    if (!col.nullable) parts.push('NOT NULL');
  } else {
    if (emitInlinePk) {
      parts.push('PRIMARY KEY');
      if (col.isAutoIncrement && !opts.withoutRowid) parts.push('AUTOINCREMENT');
    }
    if (!col.nullable && !emitInlinePk) parts.push('NOT NULL');
    if (
      col.defaultValue !== undefined &&
      col.defaultValue !== null &&
      col.defaultValue.trim() !== ''
    ) {
      parts.push(`DEFAULT ${formatSqliteDefault(col.defaultValue)}`);
    }
    if (col.isUnique && !col.isPrimaryKey) parts.push('UNIQUE');
  }

  return parts.join(' ');
}

export function buildFreshTableOptions(
  def: Pick<TableDefinition, 'withoutRowid' | 'strict'>
): string {
  const opts: string[] = [];
  if (def.withoutRowid) opts.push('WITHOUT ROWID');
  if (def.strict) opts.push('STRICT');
  return opts.length > 0 ? ` ${opts.join(', ')}` : '';
}

/** The new name of a column. SQLite compares names without case. */
function renameLookup(colRenames: Map<string, string>): (column: string) => string {
  const byLower = new Map([...colRenames].map(([from, to]) => [from.toLowerCase(), to]));
  return column => byLower.get(column.toLowerCase()) ?? column;
}

function buildFkClause(
  fk: ForeignKeyDefinition,
  extras?: { constraintPrefix?: string; matchClause?: string; deferrableClause?: string }
): string {
  const prefix =
    extras?.constraintPrefix !== undefined
      ? extras.constraintPrefix
      : fk.name.trim()
        ? `CONSTRAINT ${q(fk.name)} `
        : '';
  const fkCols = fk.columns.map(q).join(', ');
  const refCols =
    fk.referencedColumns.length > 0 ? ` (${fk.referencedColumns.map(q).join(', ')})` : '';
  let line = `${prefix}FOREIGN KEY (${fkCols}) REFERENCES ${q(fk.referencedTable)}${refCols}`;
  if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') line += ` ON UPDATE ${fk.onUpdate}`;
  if (fk.onDelete && fk.onDelete !== 'NO ACTION') line += ` ON DELETE ${fk.onDelete}`;
  if (extras?.matchClause) line += ` ${extras.matchClause}`;
  if (extras?.deferrableClause) line += ` ${extras.deferrableClause}`;
  return line;
}

function buildInlineReferencesClause(
  fk: ForeignKeyDefinition,
  extras?: { constraintPrefix?: string; matchClause?: string; deferrableClause?: string }
): string {
  const prefix = extras?.constraintPrefix ?? '';
  const refCols =
    fk.referencedColumns.length > 0 ? `(${fk.referencedColumns.map(q).join(', ')})` : '';
  let line = `${prefix}REFERENCES ${q(fk.referencedTable)}${refCols}`;
  if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') line += ` ON UPDATE ${fk.onUpdate}`;
  if (fk.onDelete && fk.onDelete !== 'NO ACTION') line += ` ON DELETE ${fk.onDelete}`;
  if (extras?.matchClause) line += ` ${extras.matchClause}`;
  if (extras?.deferrableClause) line += ` ${extras.deferrableClause}`;
  return line;
}

function buildCheckLine(chk: CheckConstraintDefinition): string {
  const prefix = chk.name.trim() ? `CONSTRAINT ${q(chk.name)} ` : '';
  return `${prefix}CHECK (${chk.expression.trim()})`;
}

/** Builds a brand-new `CREATE TABLE` statement from a `TableDefinition` (no prior DDL). */
export function buildFreshCreateTableSql(
  def: TableDefinition,
  opts: { tableName?: string; schema?: string; ifNotExists?: boolean } = {}
): string {
  const pkCols = def.columns.filter(c => c.isPrimaryKey);
  const compositePk = pkCols.length > 1;
  const withoutRowid = !!def.withoutRowid;

  const lines = def.columns.map(c =>
    buildFreshColumnDdl(c, { inlinePrimaryKey: !compositePk, withoutRowid })
  );

  if (compositePk) {
    const names = pkCols.map(c => c.name);
    const knownPkIdx = def.indexes?.find(
      i =>
        i.isPrimary && i.columns.length === names.length && i.columns.every(c => names.includes(c))
    );
    const ordered = knownPkIdx ? knownPkIdx.columns : names;
    lines.push(`PRIMARY KEY (${ordered.map(q).join(', ')})`);
  }

  for (const fk of def.foreignKeys ?? []) {
    if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
      lines.push(buildFkClause(fk));
    }
  }

  for (const chk of def.checks ?? []) {
    if (chk.expression.trim() && chk.enforced !== false) {
      lines.push(buildCheckLine(chk));
    }
  }

  const target = qualifySqliteName(opts.tableName ?? def.name, opts.schema);
  const ifne = opts.ifNotExists ? 'IF NOT EXISTS ' : '';
  return `CREATE TABLE ${ifne}${target} (\n  ${lines.join(',\n  ')}\n)${buildFreshTableOptions(def)}`;
}

// ── Live-DDL matching & patching ──────────────

export interface ExistingFkRecord {
  location: 'inline' | 'table';
  columnOrigName?: string;
  clauseIndex?: number;
  constraintIndex?: number;
  syntheticName: string;
  constraintName?: string;
  constraintPrefix: string;
  columns: string[];
  spec: ParsedForeignKeySpec;
  raw: string;
}

export function fkSignature(
  columns: string[],
  referencedTable: string,
  referencedColumns: string[],
  onUpdate: string,
  onDelete: string
): string {
  return JSON.stringify([
    columns.map(c => c.toLowerCase()),
    referencedTable.toLowerCase(),
    referencedColumns.map(c => c.toLowerCase()),
    (onUpdate || 'NO ACTION').toUpperCase(),
    (onDelete || 'NO ACTION').toUpperCase()
  ]);
}

/** Collects every inline `REFERENCES` and table-level `FOREIGN KEY` in declaration order,
 *  assigning the reverse-ordered `fk_<table>_<id>` names that `PRAGMA foreign_key_list` uses. */
export function collectExistingFks(
  parsed: ParsedCreateTable,
  oldTableName: string
): ExistingFkRecord[] {
  const rawList: Omit<ExistingFkRecord, 'syntheticName'>[] = [];

  for (const entry of parsed.entries) {
    if (entry.kind === 'column') {
      entry.clauses.forEach((clause, clauseIndex) => {
        if (clause.kind === 'references' && clause.fk) {
          rawList.push({
            location: 'inline',
            columnOrigName: entry.name,
            clauseIndex,
            constraintName: clause.constraintName,
            constraintPrefix: clause.constraintPrefix,
            columns: [entry.name],
            spec: clause.fk,
            raw: clause.raw
          });
        }
      });
    } else if (entry.kind === 'foreign_key') {
      rawList.push({
        location: 'table',
        constraintIndex: parsed.constraints.indexOf(entry),
        constraintName: entry.constraintName,
        constraintPrefix: entry.constraintPrefix,
        columns: entry.columns,
        spec: entry.fk,
        raw: entry.raw
      });
    }
  }

  const total = rawList.length;
  return rawList.map((rec, idx) => ({
    ...rec,
    syntheticName: `fk_${oldTableName}_${total - 1 - idx}`
  }));
}

interface MatchedFkAction {
  kind: 'keep' | 'update' | 'drop';
  newFk?: ForeignKeyDefinition;
  record: ExistingFkRecord;
}

interface AddedFk {
  fk: ForeignKeyDefinition;
  /** The inline key it was, before it moved to another column. */
  movedFrom?: ExistingFkRecord;
}

function matchExistingFks(
  existing: ExistingFkRecord[],
  newFks: ForeignKeyDefinition[],
  oldTableName: string,
  newTableName: string,
  colRenames: Map<string, string>,
  survivingColsLower: Set<string>
): { byExisting: Map<ExistingFkRecord, MatchedFkAction>; added: AddedFk[] } {
  const renameCol = renameLookup(colRenames);
  const isSelf = (tbl: string) => tbl.toLowerCase() === oldTableName.toLowerCase();

  const existingRenamedSig = (rec: ExistingFkRecord) => {
    const cols = rec.columns.map(renameCol);
    const refTbl = isSelf(rec.spec.referencedTable) ? newTableName : rec.spec.referencedTable;
    const refCols = isSelf(rec.spec.referencedTable)
      ? rec.spec.referencedColumns.map(renameCol)
      : rec.spec.referencedColumns;
    return fkSignature(cols, refTbl, refCols, rec.spec.onUpdate, rec.spec.onDelete);
  };

  const newFkNormalized = newFks
    .filter(fk => fk.columns.length > 0 && fk.referencedTable)
    .map(fk => {
      const cols = fk.columns.map(renameCol);
      const refSelf = isSelf(fk.referencedTable);
      const refTbl = refSelf ? newTableName : fk.referencedTable;
      const refCols = refSelf ? fk.referencedColumns.map(renameCol) : fk.referencedColumns;
      return { fk: { ...fk, columns: cols, referencedTable: refTbl, referencedColumns: refCols } };
    });

  const usedNew = new Set<number>();
  const moved: AddedFk[] = [];
  const hasNameOf = (fk: ForeignKeyDefinition, rec: ExistingFkRecord) =>
    fk.name === rec.syntheticName ||
    (rec.constraintName !== undefined && fk.name === rec.constraintName);
  const isOn = (fk: ForeignKeyDefinition, columns: string[]) =>
    fk.columns.join('\0').toLowerCase() === columns.join('\0').toLowerCase();
  const byExisting = new Map<ExistingFkRecord, MatchedFkAction>();

  // Pass 1: exact signature match (unchanged FK — keep verbatim!). Two keys can be alike but for a clause the editor does
  // not show, so the ones that also have the name go first.
  for (const needsName of [true, false]) {
    for (const rec of existing) {
      if (byExisting.has(rec)) continue;
      const sig = existingRenamedSig(rec);
      const omittedRefCols = rec.spec.referencedColumns.length === 0;
      const idx = newFkNormalized.findIndex(({ fk }, i) => {
        if (usedNew.has(i) || (needsName && !hasNameOf(fk, rec))) return false;
        const refCols = omittedRefCols ? [] : fk.referencedColumns;
        return (
          fkSignature(fk.columns, fk.referencedTable, refCols, fk.onUpdate, fk.onDelete) === sig
        );
      });
      if (idx === -1) continue;
      usedNew.add(idx);
      const allColsSurvive = rec.columns.every(c =>
        survivingColsLower.has(renameCol(c).toLowerCase())
      );
      byExisting.set(
        rec,
        allColsSurvive
          ? { kind: 'keep', newFk: newFkNormalized[idx].fk, record: rec }
          : { kind: 'drop', record: rec }
      );
    }
  }

  // Pass 2: match by syntheticName or real constraintName (edited FK — preserve DEFERRABLE/MATCH/name!)
  for (const rec of existing) {
    if (byExisting.has(rec)) continue;
    const idx = newFkNormalized.findIndex((item, i) => !usedNew.has(i) && hasNameOf(item.fk, rec));
    const edited = newFkNormalized[idx]?.fk;
    if (edited && rec.location === 'inline' && !isOn(edited, rec.columns.map(renameCol))) {
      usedNew.add(idx);
      moved.push({ fk: edited, movedFrom: rec });
      byExisting.set(rec, { kind: 'drop', record: rec });
    } else if (edited) {
      usedNew.add(idx);
      byExisting.set(rec, { kind: 'update', newFk: edited, record: rec });
    } else {
      byExisting.set(rec, { kind: 'drop', record: rec });
    }
  }

  const added = [...moved, ...newFkNormalized.filter((_, i) => !usedNew.has(i))];
  return { byExisting, added };
}

function rewriteTableFkRaw(
  rec: ExistingFkRecord,
  oldTableName: string,
  newTableName: string,
  colRenames: Map<string, string>
): string {
  const renameCol = renameLookup(colRenames);
  const isRenamed = (c: string) => renameCol(c) !== c;
  const needsColRename =
    rec.columns.some(isRenamed) ||
    (rec.spec.referencedTable.toLowerCase() === oldTableName.toLowerCase() &&
      rec.spec.referencedColumns.some(isRenamed));
  const needsSelfRename =
    oldTableName !== newTableName &&
    rec.spec.referencedTable.toLowerCase() === oldTableName.toLowerCase();

  if (!needsColRename && !needsSelfRename) return rec.raw;

  const refSelf = rec.spec.referencedTable.toLowerCase() === oldTableName.toLowerCase();
  const updatedFk: ForeignKeyDefinition = {
    name: rec.constraintName ?? '',
    columns: rec.columns.map(renameCol),
    referencedTable: refSelf ? newTableName : rec.spec.referencedTable,
    referencedColumns: refSelf
      ? rec.spec.referencedColumns.map(renameCol)
      : rec.spec.referencedColumns,
    onUpdate: rec.spec.onUpdate as ForeignKeyDefinition['onUpdate'],
    onDelete: rec.spec.onDelete as ForeignKeyDefinition['onDelete']
  };
  return buildFkClause(updatedFk, {
    constraintPrefix: rec.constraintPrefix,
    matchClause: rec.spec.matchClause,
    deferrableClause: rec.spec.deferrableClause
  });
}

function patchPrimaryKeyClause(
  clause: ParsedColumnClause,
  isAutoIncrement: boolean,
  withoutRowid: boolean
): string {
  const wantAi = isAutoIncrement && !withoutRowid;
  if (Boolean(clause.hasAutoIncrement) === wantAi) return clause.raw;
  const parts = [`${clause.constraintPrefix}PRIMARY KEY`];
  if (clause.pkOrder) parts.push(clause.pkOrder);
  if (clause.onConflict) parts.push(`ON CONFLICT ${clause.onConflict}`);
  if (wantAi) parts.push('AUTOINCREMENT');
  return parts.join(' ');
}

function patchExistingColumn(
  parsed: ParsedColumnEntry,
  newCol: ColumnDefinition,
  oldCol: ColumnDefinition,
  ctx: {
    isCompositePk: boolean;
    withoutRowid: boolean;
    colRenames: Map<string, string>;
    oldTableName: string;
    newTableName: string;
    inlineFkActions: Map<number, MatchedFkAction>;
    columnChanged: boolean;
    inlinePkModeChanged: boolean;
  }
): string {
  const renamed = newCol.name !== parsed.name;
  const renameCol = renameLookup(ctx.colRenames);
  const isRenamed = (c: string) => renameCol(c) !== c;
  const hasInlineFkEdit = [...ctx.inlineFkActions.values()].some(
    a =>
      a.kind !== 'keep' ||
      (a.record.spec.referencedTable.toLowerCase() === ctx.oldTableName.toLowerCase() &&
        (ctx.oldTableName !== ctx.newTableName || a.record.spec.referencedColumns.some(isRenamed)))
  );

  // Untouched column — keep character for character!
  if (!ctx.columnChanged && !ctx.inlinePkModeChanged && !hasInlineFkEdit) {
    if (ctx.colRenames.size === 0) return parsed.raw;
    const edits: Array<{ start: number; end: number; replacement: string }> = renamed
      ? [{ start: parsed.nameStart, end: parsed.nameEnd, replacement: q(newCol.name) }]
      : [];
    for (const clause of parsed.clauses) {
      if (clause.kind === 'check' || clause.kind === 'generated') {
        const rewritten = rewriteExprIdentifiers(clause.raw, ctx.colRenames);
        if (rewritten !== clause.raw) {
          edits.push({ start: clause.start, end: clause.end, replacement: rewritten });
        }
      }
    }
    return applySpanEdits(parsed.raw, edits);
  }

  // Modified column — rebuild only the changed pieces while keeping every unknown clause verbatim.
  const nameText = renamed ? q(newCol.name) : parsed.nameRaw;
  const typeChanged = normalizeSqliteColType(newCol) !== normalizeSqliteColType(oldCol);
  const typeText = typeChanged ? formatSqliteColType(newCol) : parsed.typeRaw;
  const parts: string[] = [typeText ? `${nameText} ${typeText}` : nameText];

  const emitInlinePk = !ctx.isCompositePk && newCol.isPrimaryKey;
  const wantDefault = normalizeSqliteDefault(newCol.defaultValue);
  const oldDefault = normalizeSqliteDefault(oldCol.defaultValue);
  const wantCollation = (newCol.collation ?? '').trim();
  const oldCollation = (oldCol.collation ?? '').trim();
  const wantGenerated = Boolean(newCol.isGenerated && newCol.generationExpression?.trim());

  let sawPk = false;
  let sawNotNull = false;
  let sawDefault = false;
  let sawCollation = false;
  let sawUnique = false;
  let sawGenerated = false;

  parsed.clauses.forEach((clause, idx) => {
    switch (clause.kind) {
      case 'check': {
        const rewritten =
          ctx.colRenames.size > 0 ? rewriteExprIdentifiers(clause.raw, ctx.colRenames) : clause.raw;
        parts.push(rewritten);
        break;
      }
      case 'primary_key': {
        if (emitInlinePk && !wantGenerated) {
          sawPk = true;
          parts.push(patchPrimaryKeyClause(clause, newCol.isAutoIncrement, ctx.withoutRowid));
        }
        break;
      }
      case 'not_null': {
        if (!newCol.nullable) {
          sawNotNull = true;
          parts.push(clause.raw);
        }
        break;
      }
      case 'null': {
        if (newCol.nullable) parts.push(clause.raw);
        break;
      }
      case 'unique': {
        if (newCol.isUnique && !newCol.isPrimaryKey && !wantGenerated) {
          sawUnique = true;
          parts.push(clause.raw);
        }
        break;
      }
      case 'default': {
        if (!wantGenerated && wantDefault) {
          sawDefault = true;
          if (wantDefault === oldDefault) {
            parts.push(clause.raw);
          } else {
            parts.push(`${clause.constraintPrefix}DEFAULT ${wantDefault}`);
          }
        }
        break;
      }
      case 'collate': {
        if (wantCollation) {
          sawCollation = true;
          if (wantCollation.toUpperCase() === oldCollation.toUpperCase()) {
            parts.push(clause.raw);
          } else {
            parts.push(`${clause.constraintPrefix}COLLATE ${formatCollationName(wantCollation)}`);
          }
        }
        break;
      }
      case 'generated': {
        if (wantGenerated) {
          sawGenerated = true;
          const exprChanged =
            (newCol.generationExpression ?? '').trim() !==
              (oldCol.generationExpression ?? '').trim() ||
            (newCol.generationType ?? 'VIRTUAL').toUpperCase() !==
              (oldCol.generationType ?? 'VIRTUAL').toUpperCase();
          if (!exprChanged) {
            const rewritten =
              ctx.colRenames.size > 0
                ? rewriteExprIdentifiers(clause.raw, ctx.colRenames)
                : clause.raw;
            parts.push(rewritten);
          } else {
            parts.push(
              `${clause.constraintPrefix}GENERATED ALWAYS AS (${newCol.generationExpression!.trim()}) ${newCol.generationType || 'VIRTUAL'}`
            );
          }
        }
        break;
      }
      case 'references': {
        const action = ctx.inlineFkActions.get(idx);
        if (!action || action.kind === 'drop') break;
        if (action.kind === 'keep') {
          const rec = action.record;
          const refSelf = rec.spec.referencedTable.toLowerCase() === ctx.oldTableName.toLowerCase();
          const needsRewrite =
            refSelf &&
            (ctx.oldTableName !== ctx.newTableName || rec.spec.referencedColumns.some(isRenamed));
          parts.push(
            needsRewrite && action.newFk
              ? buildInlineReferencesClause(action.newFk, {
                  constraintPrefix: rec.constraintPrefix,
                  matchClause: rec.spec.matchClause,
                  deferrableClause: rec.spec.deferrableClause
                })
              : clause.raw
          );
        } else if (action.kind === 'update' && action.newFk) {
          parts.push(
            buildInlineReferencesClause(action.newFk, {
              constraintPrefix: action.record.constraintPrefix,
              matchClause: action.record.spec.matchClause,
              deferrableClause: action.record.spec.deferrableClause
            })
          );
        }
        break;
      }
    }
  });

  if (wantCollation && !sawCollation) parts.push(`COLLATE ${formatCollationName(wantCollation)}`);
  if (wantGenerated && !sawGenerated) {
    parts.push(
      `GENERATED ALWAYS AS (${newCol.generationExpression!.trim()}) ${newCol.generationType || 'VIRTUAL'}`
    );
  }
  if (emitInlinePk && !wantGenerated && !sawPk) {
    parts.push(
      newCol.isAutoIncrement && !ctx.withoutRowid ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY'
    );
  }
  const omitRowidNotNull =
    emitInlinePk && oldCol.nullable && /^INTEGER$/i.test(typeText) && !ctx.withoutRowid;
  if (!newCol.nullable && !sawNotNull && !omitRowidNotNull) {
    parts.push('NOT NULL');
  }
  if (!wantGenerated && wantDefault && !sawDefault) parts.push(`DEFAULT ${wantDefault}`);
  if (!wantGenerated && newCol.isUnique && !newCol.isPrimaryKey && !sawUnique) {
    parts.push('UNIQUE');
  }

  return parts.join(' ');
}

function rewriteIndexedConstraintRaw(
  constraint: Extract<ParsedTableConstraint, { kind: 'primary_key' | 'unique' }>,
  colRenames: Map<string, string>
): string {
  if (colRenames.size === 0) return constraint.raw;
  const lowerRenames = new Map<string, string>();
  for (const [o, n] of colRenames) lowerRenames.set(o.toLowerCase(), n);
  const parts = constraint.columns.map(c => {
    const nextName = lowerRenames.get(c.name.toLowerCase());
    if (!nextName) return c.raw;
    const relEnd = c.nameEnd - c.nameStart;
    return q(nextName) + c.raw.slice(relEnd);
  });
  const kwName = constraint.kind === 'primary_key' ? 'PRIMARY KEY' : 'UNIQUE';
  const oc = constraint.onConflict ? ` ON CONFLICT ${constraint.onConflict}` : '';
  return `${constraint.constraintPrefix}${kwName} (${parts.join(', ')})${oc}`;
}

export interface PatchCreateTableInput {
  parsed: ParsedCreateTable;
  oldDef: TableDefinition;
  newDef: TableDefinition;
  tempTableName: string;
  schema?: string;
  colRenames: Map<string, string>;
  modifiedOrigNames: Set<string>;
  pkChanged: boolean;
}

/** Builds `CREATE TABLE "<temp>" (...)` by patching only changed definitions from the live DDL. */
export function buildPatchedCreateTableSql(input: PatchCreateTableInput): string {
  const {
    parsed,
    oldDef,
    newDef,
    tempTableName,
    schema,
    colRenames,
    modifiedOrigNames,
    pkChanged
  } = input;
  const withoutRowid = !!newDef.withoutRowid;
  const oldPkCols = oldDef.columns.filter(c => c.isPrimaryKey);
  const newPkCols = newDef.columns.filter(c => c.isPrimaryKey);
  const wasCompositePk = oldPkCols.length > 1;
  const isCompositePk = newPkCols.length > 1;
  const oldHadTablePk = parsed.constraints.some(c => c.kind === 'primary_key');

  const parsedColsByOrig = new Map(parsed.columns.map(c => [c.name, c]));
  const oldColsByName = new Map(oldDef.columns.map(c => [c.name, c]));
  const survivingColsLower = new Set(newDef.columns.map(c => c.name.toLowerCase()));

  // Match inline + table-level FKs in one unified pass so inline FKs are never duplicated.
  const existingFks = collectExistingFks(parsed, oldDef.name);
  const { byExisting: fkMatches, added: addedFks } = matchExistingFks(
    existingFks,
    newDef.foreignKeys ?? [],
    oldDef.name,
    newDef.name,
    colRenames,
    survivingColsLower
  );

  const inlineFkActionsByCol = new Map<string, Map<number, MatchedFkAction>>();
  for (const [rec, action] of fkMatches) {
    if (
      rec.location === 'inline' &&
      rec.columnOrigName !== undefined &&
      rec.clauseIndex !== undefined
    ) {
      let colMap = inlineFkActionsByCol.get(rec.columnOrigName);
      if (!colMap) {
        colMap = new Map();
        inlineFkActionsByCol.set(rec.columnOrigName, colMap);
      }
      colMap.set(rec.clauseIndex, action);
    }
  }

  const withTrivia = (body: string, e: { leadingComment?: string; trailingComment?: string }) =>
    `${e.leadingComment ?? ''}${body}${e.trailingComment ? ` ${e.trailingComment}` : ''}`;

  // Keep a single-column table-level PRIMARY KEY as a table constraint while the PK is unchanged.
  const keepTablePk = !pkChanged && oldHadTablePk;

  const lines: string[] = [];
  for (const newCol of newDef.columns) {
    const orig = newCol.originalName ?? newCol.name;
    const parsedCol = parsedColsByOrig.get(orig);
    const oldCol = oldColsByName.get(orig);
    if (!parsedCol || !oldCol) {
      lines.push(buildFreshColumnDdl(newCol, { inlinePrimaryKey: !isCompositePk, withoutRowid }));
      continue;
    }
    const inlinePkModeChanged =
      !keepTablePk &&
      (wasCompositePk !== isCompositePk ||
        (oldHadTablePk && !isCompositePk && newCol.isPrimaryKey));
    const patched = patchExistingColumn(parsedCol, newCol, oldCol, {
      isCompositePk: isCompositePk || keepTablePk,
      withoutRowid,
      colRenames,
      oldTableName: oldDef.name,
      newTableName: newDef.name,
      inlineFkActions: inlineFkActionsByCol.get(orig) ?? new Map(),
      columnChanged: modifiedOrigNames.has(orig),
      inlinePkModeChanged
    });
    lines.push(withTrivia(patched, parsedCol));
  }

  const renameCol = renameLookup(colRenames);

  const remainingChecks = (newDef.checks ?? []).filter(
    c => c.expression.trim() && c.enforced !== false
  );
  const matchedCheckIdx = new Set<number>();
  let emittedTablePk = false;

  parsed.constraints.forEach((constraint, constraintIdx) => {
    let emitted: string | undefined;
    switch (constraint.kind) {
      case 'primary_key': {
        if (!pkChanged && isCompositePk) {
          emittedTablePk = true;
          emitted = rewriteIndexedConstraintRaw(constraint, colRenames);
        } else if (!pkChanged && !isCompositePk && newPkCols.length === 1) {
          const pkCol = newPkCols[0];
          const parsedPkCol = parsedColsByOrig.get(pkCol.originalName ?? pkCol.name);
          if (parsedPkCol && !parsedPkCol.isPrimaryKey) {
            emittedTablePk = true;
            emitted = rewriteIndexedConstraintRaw(constraint, colRenames);
          }
        } else if (isCompositePk) {
          emittedTablePk = true;
          const oldOrder = constraint.columns.map(c => renameCol(c.name));
          const newPkNames = newPkCols.map(c => c.name);
          const kept = oldOrder.filter(name => newPkNames.includes(name));
          const extra = newPkNames.filter(name => !kept.includes(name));
          const oc = constraint.onConflict ? ` ON CONFLICT ${constraint.onConflict}` : '';
          emitted = `${constraint.constraintPrefix}PRIMARY KEY (${[...kept, ...extra].map(q).join(', ')})${oc}`;
        }
        break;
      }
      case 'unique': {
        if (
          constraint.columns.every(c => survivingColsLower.has(renameCol(c.name).toLowerCase()))
        ) {
          emitted = rewriteIndexedConstraintRaw(constraint, colRenames);
        }
        break;
      }
      case 'check': {
        const idx = remainingChecks.findIndex(
          (chk, i) =>
            !matchedCheckIdx.has(i) &&
            (chk.name || '') === (constraint.constraintName || '') &&
            chk.expression.trim() === constraint.expression.trim()
        );
        if (idx !== -1) {
          matchedCheckIdx.add(idx);
          emitted =
            colRenames.size > 0
              ? rewriteExprIdentifiers(constraint.raw, colRenames)
              : constraint.raw;
        }
        break;
      }
      case 'foreign_key': {
        const rec = existingFks.find(
          r => r.location === 'table' && r.constraintIndex === constraintIdx
        );
        const action = rec ? fkMatches.get(rec) : undefined;
        if (action?.kind === 'keep') {
          emitted = rewriteTableFkRaw(action.record, oldDef.name, newDef.name, colRenames);
        } else if (action?.kind === 'update' && action.newFk) {
          emitted = buildFkClause(action.newFk, {
            constraintPrefix: action.record.constraintPrefix,
            matchClause: action.record.spec.matchClause,
            deferrableClause: action.record.spec.deferrableClause
          });
        }
        break;
      }
    }
    if (emitted) lines.push(withTrivia(emitted, constraint));
  });

  // 3. Newly added composite PK (if there was no table-level PK before)
  if (isCompositePk && !emittedTablePk) {
    lines.push(`PRIMARY KEY (${newPkCols.map(c => q(c.name)).join(', ')})`);
  }

  // 4. Newly added foreign keys
  for (const { fk, movedFrom } of addedFks) {
    if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
      lines.push(
        buildFkClause(
          fk,
          movedFrom && {
            constraintPrefix: movedFrom.constraintPrefix,
            matchClause: movedFrom.spec.matchClause,
            deferrableClause: movedFrom.spec.deferrableClause
          }
        )
      );
    }
  }

  // 5. Newly added or edited CHECK constraints
  remainingChecks.forEach((chk, i) => {
    if (matchedCheckIdx.has(i)) return;
    // The editor renames the columns alone: an expression still has the old names.
    const expression = rewriteExprIdentifiers(chk.expression, colRenames);
    lines.push(buildCheckLine({ ...chk, expression }));
  });

  const optionsUnchanged =
    parsed.withoutRowid === Boolean(newDef.withoutRowid) &&
    parsed.strict === Boolean(newDef.strict);
  const optionsSuffix =
    optionsUnchanged && parsed.optionsRaw
      ? ` ${parsed.optionsRaw}`
      : buildFreshTableOptions(newDef);

  const target = qualifySqliteName(tempTableName, schema);
  return `CREATE TABLE ${target} (\n  ${lines.join(',\n  ')}\n)${optionsSuffix}`;
}
