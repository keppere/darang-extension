// ──────────────────────────────────────────────
// SQLite CREATE TABLE DDL parser — splits a stored CREATE TABLE statement into columns and
// constraints while keeping raw source spans intact so untouched definitions survive rebuilds.
// ──────────────────────────────────────────────

import type { CheckConstraintDefinition } from '@shared/types/query.types';
import {
  findMatchingParen,
  isIdentOrWord,
  kw,
  scanSqliteTokens,
  significantTokens,
  splitTopLevelTokenRanges,
  unquoteSqliteIdent,
  type SqliteToken
} from './sqliteTokens';

export interface ParsedIndexedCol {
  name: string;
  raw: string;
  nameStart: number;
  nameEnd: number;
}

export interface ParsedForeignKeySpec {
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: string;
  onDelete: string;
  matchClause?: string;
  deferrableClause?: string;
}

export interface ParsedColumnClause {
  kind:
    | 'primary_key'
    | 'not_null'
    | 'null'
    | 'unique'
    | 'check'
    | 'default'
    | 'collate'
    | 'references'
    | 'generated';
  raw: string;
  constraintPrefix: string;
  constraintName?: string;
  start: number;
  end: number;
  hasAutoIncrement?: boolean;
  pkOrder?: 'ASC' | 'DESC';
  onConflict?: string;
  defaultValue?: string;
  collation?: string;
  checkExpression?: string;
  generationExpression?: string;
  generationType?: 'VIRTUAL' | 'STORED';
  fk?: ParsedForeignKeySpec;
}

export interface ParsedColumnEntry {
  kind: 'column';
  raw: string;
  leadingComment?: string;
  trailingComment?: string;
  name: string;
  nameRaw: string;
  nameStart: number;
  nameEnd: number;
  typeRaw: string;
  typeStart: number;
  typeEnd: number;
  clauses: ParsedColumnClause[];
  isPrimaryKey: boolean;
  hasAutoIncrement: boolean;
  isUnique: boolean;
  defaultValue?: string;
  collation?: string;
  isGenerated: boolean;
  generationExpression?: string;
  generationType?: 'VIRTUAL' | 'STORED';
}

export type ParsedTableConstraint =
  | {
      kind: 'primary_key';
      raw: string;
      leadingComment?: string;
      trailingComment?: string;
      constraintName?: string;
      constraintPrefix: string;
      columns: ParsedIndexedCol[];
      onConflict?: string;
    }
  | {
      kind: 'unique';
      raw: string;
      leadingComment?: string;
      trailingComment?: string;
      constraintName?: string;
      constraintPrefix: string;
      columns: ParsedIndexedCol[];
      onConflict?: string;
    }
  | {
      kind: 'check';
      raw: string;
      leadingComment?: string;
      trailingComment?: string;
      constraintName?: string;
      constraintPrefix: string;
      expression: string;
    }
  | {
      kind: 'foreign_key';
      raw: string;
      leadingComment?: string;
      trailingComment?: string;
      constraintName?: string;
      constraintPrefix: string;
      columns: string[];
      fk: ParsedForeignKeySpec;
    };

export type ParsedTableEntry = ParsedColumnEntry | ParsedTableConstraint;

export interface ParsedCreateTable {
  entries: ParsedTableEntry[];
  columns: ParsedColumnEntry[];
  constraints: ParsedTableConstraint[];
  withoutRowid: boolean;
  strict: boolean;
  optionsRaw: string;
}

interface ClausePrefix {
  start: number;
  constraintName?: string;
  constraintPrefix: string;
  nextIdx: number;
}

function parseOnConflict(
  toks: SqliteToken[],
  idx: number
): { onConflict: string; nextIdx: number } | null {
  if (
    kw(toks[idx]) === 'ON' &&
    kw(toks[idx + 1]) === 'CONFLICT' &&
    toks[idx + 2]?.kind === 'word'
  ) {
    return { onConflict: toks[idx + 2].value.toUpperCase(), nextIdx: idx + 3 };
  }
  return null;
}

function parseReferencesClause(
  sql: string,
  toks: SqliteToken[],
  startIdx: number
): { fk: ParsedForeignKeySpec; nextIdx: number } {
  let i = startIdx + 1;
  const referencedTable = toks[i] ? unquoteSqliteIdent(toks[i].value) : '';
  if (toks[i]) i++;

  const referencedColumns: string[] = [];
  if (toks[i]?.kind === 'punct' && toks[i].value === '(') {
    const close = findMatchingParen(toks, i);
    if (close !== -1) {
      for (const r of splitTopLevelTokenRanges(toks, i + 1, close)) {
        if (toks[r.startIdx]) referencedColumns.push(unquoteSqliteIdent(toks[r.startIdx].value));
      }
      i = close + 1;
    }
  }

  let onUpdate = 'NO ACTION';
  let onDelete = 'NO ACTION';
  const matchParts: string[] = [];

  while (i < toks.length) {
    if (kw(toks[i]) === 'ON' && (kw(toks[i + 1]) === 'DELETE' || kw(toks[i + 1]) === 'UPDATE')) {
      const which = kw(toks[i + 1]);
      i += 2;
      let action = 'NO ACTION';
      if (kw(toks[i]) === 'SET' && (kw(toks[i + 1]) === 'NULL' || kw(toks[i + 1]) === 'DEFAULT')) {
        action = `SET ${kw(toks[i + 1])}`;
        i += 2;
      } else if (kw(toks[i]) === 'NO' && kw(toks[i + 1]) === 'ACTION') {
        action = 'NO ACTION';
        i += 2;
      } else if (kw(toks[i]) === 'CASCADE' || kw(toks[i]) === 'RESTRICT') {
        action = kw(toks[i]);
        i += 1;
      }
      if (which === 'DELETE') onDelete = action;
      else onUpdate = action;
      continue;
    }
    if (kw(toks[i]) === 'MATCH' && isIdentOrWord(toks[i + 1])) {
      matchParts.push(sql.slice(toks[i].start, toks[i + 1].end));
      i += 2;
      continue;
    }
    break;
  }

  let deferrableClause: string | undefined;
  const defStart = i;
  if (kw(toks[i]) === 'NOT' && kw(toks[i + 1]) === 'DEFERRABLE') i += 2;
  else if (kw(toks[i]) === 'DEFERRABLE') i += 1;
  if (i > defStart) {
    if (
      kw(toks[i]) === 'INITIALLY' &&
      (kw(toks[i + 1]) === 'DEFERRED' || kw(toks[i + 1]) === 'IMMEDIATE')
    ) {
      i += 2;
    }
    deferrableClause = sql.slice(toks[defStart].start, toks[i - 1].end);
  }

  return {
    fk: {
      referencedTable,
      referencedColumns,
      onUpdate,
      onDelete,
      matchClause: matchParts.length > 0 ? matchParts.join(' ') : undefined,
      deferrableClause
    },
    nextIdx: i
  };
}

function parseIndexedColumns(
  sql: string,
  toks: SqliteToken[],
  openIdx: number,
  closeIdx: number
): ParsedIndexedCol[] {
  const cols: ParsedIndexedCol[] = [];
  for (const r of splitTopLevelTokenRanges(toks, openIdx + 1, closeIdx)) {
    const first = toks[r.startIdx];
    const last = toks[r.endIdx - 1];
    cols.push({
      name: unquoteSqliteIdent(first.value),
      raw: sql.slice(first.start, last.end),
      nameStart: first.start,
      nameEnd: first.end
    });
  }
  return cols;
}

function isColumnConstraintStarter(toks: SqliteToken[], idx: number): boolean {
  const w = kw(toks[idx]);
  if (!w) return false;
  if (
    w === 'CONSTRAINT' ||
    w === 'UNIQUE' ||
    w === 'CHECK' ||
    w === 'DEFAULT' ||
    w === 'COLLATE' ||
    w === 'REFERENCES' ||
    w === 'NULL'
  ) {
    return true;
  }
  if (w === 'PRIMARY' && kw(toks[idx + 1]) === 'KEY') return true;
  if (w === 'NOT' && kw(toks[idx + 1]) === 'NULL') return true;
  if (w === 'GENERATED' && kw(toks[idx + 1]) === 'ALWAYS' && kw(toks[idx + 2]) === 'AS') {
    return true;
  }
  return w === 'AS' && toks[idx + 1]?.value === '(';
}

function readClausePrefix(
  entryRaw: string,
  baseOffset: number,
  toks: SqliteToken[],
  startIdx: number
): ClausePrefix {
  const start = toks[startIdx].start - baseOffset;
  if (kw(toks[startIdx]) === 'CONSTRAINT' && isIdentOrWord(toks[startIdx + 1])) {
    const constraintName = unquoteSqliteIdent(toks[startIdx + 1].value);
    const prefixEnd = toks[startIdx + 2]
      ? toks[startIdx + 2].start - baseOffset
      : toks[startIdx + 1].end - baseOffset;
    return {
      start,
      constraintName,
      constraintPrefix: entryRaw.slice(start, prefixEnd),
      nextIdx: startIdx + 2
    };
  }
  return { start, constraintPrefix: '', nextIdx: startIdx };
}

function makeClause(
  entryRaw: string,
  baseOffset: number,
  prefix: ClausePrefix,
  lastTok: SqliteToken,
  fields: Omit<ParsedColumnClause, 'raw' | 'constraintPrefix' | 'constraintName' | 'start' | 'end'>
): ParsedColumnClause {
  const end = lastTok.end - baseOffset;
  return {
    ...fields,
    raw: entryRaw.slice(prefix.start, end),
    constraintPrefix: prefix.constraintPrefix,
    constraintName: prefix.constraintName,
    start: prefix.start,
    end
  };
}

function parseSimpleColumnClause(
  entryRaw: string,
  baseOffset: number,
  toks: SqliteToken[],
  prefix: ClausePrefix
): { clause: ParsedColumnClause; nextIdx: number } | null {
  let i = prefix.nextIdx;
  const w = kw(toks[i]);

  if (w === 'PRIMARY' && kw(toks[i + 1]) === 'KEY') {
    i += 2;
    let pkOrder: 'ASC' | 'DESC' | undefined;
    if (kw(toks[i]) === 'ASC' || kw(toks[i]) === 'DESC') {
      pkOrder = kw(toks[i]) as 'ASC' | 'DESC';
      i++;
    }
    const oc = parseOnConflict(toks, i);
    if (oc) i = oc.nextIdx;
    let hasAutoIncrement = false;
    if (kw(toks[i]) === 'AUTOINCREMENT') {
      hasAutoIncrement = true;
      i++;
    }
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i - 1], {
        kind: 'primary_key',
        hasAutoIncrement,
        pkOrder,
        onConflict: oc?.onConflict
      }),
      nextIdx: i
    };
  }

  if (w === 'NOT' && kw(toks[i + 1]) === 'NULL') {
    i += 2;
    const oc = parseOnConflict(toks, i);
    if (oc) i = oc.nextIdx;
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i - 1], {
        kind: 'not_null',
        onConflict: oc?.onConflict
      }),
      nextIdx: i
    };
  }

  if (w === 'NULL') {
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i], { kind: 'null' }),
      nextIdx: i + 1
    };
  }

  if (w === 'UNIQUE') {
    i++;
    const oc = parseOnConflict(toks, i);
    if (oc) i = oc.nextIdx;
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i - 1], {
        kind: 'unique',
        onConflict: oc?.onConflict
      }),
      nextIdx: i
    };
  }

  if (w === 'COLLATE' && isIdentOrWord(toks[i + 1])) {
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i + 1], {
        kind: 'collate',
        collation: unquoteSqliteIdent(toks[i + 1].value)
      }),
      nextIdx: i + 2
    };
  }

  return null;
}

function parseComplexColumnClause(
  entryRaw: string,
  baseOffset: number,
  toks: SqliteToken[],
  prefix: ClausePrefix
): { clause: ParsedColumnClause; nextIdx: number } | null {
  let i = prefix.nextIdx;
  const w = kw(toks[i]);

  if (w === 'CHECK' && toks[i + 1]?.value === '(') {
    const close = findMatchingParen(toks, i + 1);
    if (close === -1) return null;
    const expr = entryRaw
      .slice(toks[i + 1].end - baseOffset, toks[close].start - baseOffset)
      .trim();
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[close], {
        kind: 'check',
        checkExpression: expr
      }),
      nextIdx: close + 1
    };
  }

  if (w === 'DEFAULT') {
    i++;
    const valStartIdx = i;
    if (toks[i]?.value === '(') {
      const close = findMatchingParen(toks, i);
      if (close === -1) return null;
      i = close + 1;
    } else if (
      toks[i]?.kind === 'op' &&
      (toks[i].value === '+' || toks[i].value === '-') &&
      toks[i + 1]?.kind === 'number'
    ) {
      i += 2;
    } else if (toks[i]) {
      i++;
    } else {
      return null;
    }
    const defaultValue = entryRaw
      .slice(toks[valStartIdx].start - baseOffset, toks[i - 1].end - baseOffset)
      .trim();
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i - 1], {
        kind: 'default',
        defaultValue
      }),
      nextIdx: i
    };
  }

  if (w === 'REFERENCES') {
    const shifted = toks.map(t => ({ ...t, start: t.start - baseOffset, end: t.end - baseOffset }));
    const { fk, nextIdx } = parseReferencesClause(entryRaw, shifted, i);
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[nextIdx - 1], {
        kind: 'references',
        fk
      }),
      nextIdx
    };
  }

  if (
    (w === 'GENERATED' && kw(toks[i + 1]) === 'ALWAYS' && kw(toks[i + 2]) === 'AS') ||
    (w === 'AS' && toks[i + 1]?.value === '(')
  ) {
    const openIdx = w === 'GENERATED' ? i + 3 : i + 1;
    if (toks[openIdx]?.value !== '(') return null;
    const close = findMatchingParen(toks, openIdx);
    if (close === -1) return null;
    const expr = entryRaw
      .slice(toks[openIdx].end - baseOffset, toks[close].start - baseOffset)
      .trim();
    i = close + 1;
    let generationType: 'VIRTUAL' | 'STORED' = 'VIRTUAL';
    if (kw(toks[i]) === 'STORED') {
      generationType = 'STORED';
      i++;
    } else if (kw(toks[i]) === 'VIRTUAL') {
      generationType = 'VIRTUAL';
      i++;
    }
    return {
      clause: makeClause(entryRaw, baseOffset, prefix, toks[i - 1], {
        kind: 'generated',
        generationExpression: expr,
        generationType
      }),
      nextIdx: i
    };
  }

  return null;
}

function parseTableConstraintEntry(sql: string, toks: SqliteToken[]): ParsedTableConstraint | null {
  const baseStart = toks[0].start;
  const raw = sql.slice(baseStart, toks[toks.length - 1].end);
  let i = 0;
  let constraintName: string | undefined;
  let constraintPrefix = '';

  if (kw(toks[i]) === 'CONSTRAINT' && isIdentOrWord(toks[i + 1])) {
    constraintName = unquoteSqliteIdent(toks[i + 1].value);
    const prefixEnd = toks[i + 2] ? toks[i + 2].start : toks[i + 1].end;
    constraintPrefix = sql.slice(baseStart, prefixEnd);
    i += 2;
  }

  const w = kw(toks[i]);
  if (w === 'PRIMARY' && kw(toks[i + 1]) === 'KEY' && toks[i + 2]?.value === '(') {
    const close = findMatchingParen(toks, i + 2);
    if (close === -1) return null;
    const columns = parseIndexedColumns(sql, toks, i + 2, close);
    const oc = parseOnConflict(toks, close + 1);
    return {
      kind: 'primary_key',
      raw,
      constraintName,
      constraintPrefix,
      columns,
      onConflict: oc?.onConflict
    };
  }

  if (w === 'UNIQUE' && toks[i + 1]?.value === '(') {
    const close = findMatchingParen(toks, i + 1);
    if (close === -1) return null;
    const columns = parseIndexedColumns(sql, toks, i + 1, close);
    const oc = parseOnConflict(toks, close + 1);
    return {
      kind: 'unique',
      raw,
      constraintName,
      constraintPrefix,
      columns,
      onConflict: oc?.onConflict
    };
  }

  if (w === 'CHECK' && toks[i + 1]?.value === '(') {
    const close = findMatchingParen(toks, i + 1);
    if (close === -1) return null;
    const expression = sql.slice(toks[i + 1].end, toks[close].start).trim();
    return { kind: 'check', raw, constraintName, constraintPrefix, expression };
  }

  if (w === 'FOREIGN' && kw(toks[i + 1]) === 'KEY' && toks[i + 2]?.value === '(') {
    const close = findMatchingParen(toks, i + 2);
    if (close === -1) return null;
    const columns = parseIndexedColumns(sql, toks, i + 2, close).map(c => c.name);
    const refIdx = close + 1;
    if (kw(toks[refIdx]) !== 'REFERENCES') return null;
    const { fk } = parseReferencesClause(sql, toks, refIdx);
    return { kind: 'foreign_key', raw, constraintName, constraintPrefix, columns, fk };
  }

  return null;
}

function parseColumnEntry(sql: string, toks: SqliteToken[]): ParsedColumnEntry {
  const baseOffset = toks[0].start;
  const raw = sql.slice(baseOffset, toks[toks.length - 1].end);
  const nameTok = toks[0];
  const name = unquoteSqliteIdent(nameTok.value);
  const nameEnd = nameTok.end - baseOffset;

  let i = 1;
  const typeStartIdx = i;
  while (i < toks.length && !isColumnConstraintStarter(toks, i)) {
    if (toks[i].kind === 'punct' && toks[i].value === '(') {
      const close = findMatchingParen(toks, i);
      if (close === -1) break;
      i = close + 1;
      break;
    }
    i++;
  }

  const hasType = i > typeStartIdx;
  const typeStart = hasType ? toks[typeStartIdx].start - baseOffset : nameEnd;
  const typeEnd = hasType ? toks[i - 1].end - baseOffset : nameEnd;
  const typeRaw = hasType ? raw.slice(typeStart, typeEnd).trim() : '';

  const clauses: ParsedColumnClause[] = [];
  while (i < toks.length) {
    const prefix = readClausePrefix(raw, baseOffset, toks, i);
    const parsed =
      parseSimpleColumnClause(raw, baseOffset, toks, prefix) ??
      parseComplexColumnClause(raw, baseOffset, toks, prefix);
    if (!parsed) {
      i++;
      continue;
    }
    clauses.push(parsed.clause);
    i = parsed.nextIdx;
  }

  const pkClause = clauses.find(c => c.kind === 'primary_key');
  const defClause = clauses.find(c => c.kind === 'default');
  const colClause = clauses.find(c => c.kind === 'collate');
  const genClause = clauses.find(c => c.kind === 'generated');

  return {
    kind: 'column',
    raw,
    name,
    nameRaw: nameTok.value,
    nameStart: 0,
    nameEnd,
    typeRaw,
    typeStart,
    typeEnd,
    clauses,
    isPrimaryKey: !!pkClause,
    hasAutoIncrement: !!pkClause?.hasAutoIncrement,
    isUnique: clauses.some(c => c.kind === 'unique'),
    defaultValue: defClause?.defaultValue,
    collation: colClause?.collation,
    isGenerated: !!genClause,
    generationExpression: genClause?.generationExpression,
    generationType: genClause?.generationType
  };
}

function isTableConstraintStart(toks: SqliteToken[]): boolean {
  const w = kw(toks[0]);
  if (w === 'CONSTRAINT' || w === 'UNIQUE' || w === 'CHECK') return true;
  if (w === 'PRIMARY' && kw(toks[1]) === 'KEY') return true;
  return w === 'FOREIGN' && kw(toks[1]) === 'KEY';
}

function extractCommentTrivia(sql: string, from: number, to: number): string | undefined {
  if (to <= from) return undefined;
  const slice = sql.slice(from, to);
  const toks = scanSqliteTokens(slice).filter(t => t.kind === 'comment');
  if (toks.length === 0) return undefined;
  const first = toks[0];
  const last = toks[toks.length - 1];
  const text = slice.slice(first.start, last.end);
  return last.value.startsWith('--') ? `${text}\n` : `${text} `;
}

/** Parses a SQLite `CREATE TABLE` statement into its column definitions, table constraints, and options. */
export function parseCreateTableDdl(sql: string): ParsedCreateTable | null {
  if (!sql) return null;
  const toks = significantTokens(scanSqliteTokens(sql));
  const openIdx = toks.findIndex(t => t.kind === 'punct' && t.value === '(');
  if (openIdx === -1) return null;
  const closeIdx = findMatchingParen(toks, openIdx);
  if (closeIdx === -1) return null;

  const entries: ParsedTableEntry[] = [];
  const columns: ParsedColumnEntry[] = [];
  const constraints: ParsedTableConstraint[] = [];
  const ranges = splitTopLevelTokenRanges(toks, openIdx + 1, closeIdx);

  for (let rIdx = 0; rIdx < ranges.length; rIdx++) {
    const range = ranges[rIdx];
    const slice = toks.slice(range.startIdx, range.endIdx);
    if (slice.length === 0) continue;

    const prevDelimEnd = rIdx === 0 ? toks[openIdx].end : toks[range.startIdx - 1].end;
    const nextDelimStart =
      rIdx === ranges.length - 1 ? toks[closeIdx].start : toks[range.endIdx].start;
    const leadingComment = extractCommentTrivia(sql, prevDelimEnd, slice[0].start);
    const trailingComment = extractCommentTrivia(sql, slice[slice.length - 1].end, nextDelimStart);

    if (isTableConstraintStart(slice)) {
      const constraint = parseTableConstraintEntry(sql, slice);
      if (constraint) {
        if (leadingComment) constraint.leadingComment = leadingComment;
        if (trailingComment) constraint.trailingComment = trailingComment;
        entries.push(constraint);
        constraints.push(constraint);
        continue;
      }
    }
    const col = parseColumnEntry(sql, slice);
    if (leadingComment) col.leadingComment = leadingComment;
    if (trailingComment) col.trailingComment = trailingComment;
    entries.push(col);
    columns.push(col);
  }

  const tailToks = toks.slice(closeIdx + 1).filter(t => !(t.kind === 'punct' && t.value === ';'));
  const optionsRaw =
    tailToks.length > 0
      ? sql.slice(tailToks[0].start, tailToks[tailToks.length - 1].end).trim()
      : '';
  const tailWords = tailToks.map(kw);
  const withoutRowid = tailWords.some(
    (w, idx) => w === 'WITHOUT' && tailWords[idx + 1] === 'ROWID'
  );
  const strict = tailWords.includes('STRICT');

  return { entries, columns, constraints, withoutRowid, strict, optionsRaw };
}

/** Extracts table-level CHECK constraints from a `CREATE TABLE` statement using token parsing. */
export function parseTableCheckConstraints(sql: string): CheckConstraintDefinition[] {
  const parsed = parseCreateTableDdl(sql);
  if (!parsed) return [];
  return parsed.constraints
    .filter((c): c is Extract<ParsedTableConstraint, { kind: 'check' }> => c.kind === 'check')
    .map(c => ({
      name: c.constraintName ?? '',
      expression: c.expression,
      enforced: true
    }));
}
