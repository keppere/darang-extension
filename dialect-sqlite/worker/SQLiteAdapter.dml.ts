// ──────────────────────────────────────────────
// SQLiteAdapter — Row-level DML and editability metadata.
// ──────────────────────────────────────────────

import type Database from 'better-sqlite3';
import { basename } from 'path';
import { toSqliteBindValues } from '@ext/dialect-sqlite/shared/family/sqliteBind';
import { normalizeInsertId } from './SQLiteAdapter.query';
import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import { literalColumnDefault, type ColumnDefault } from '@shared/utils/columnDefault';
import { quoteSqliteIdent } from '@ext/dialect-sqlite/shared/family/sqliteTokens';
import {
  readsThroughUnclearView,
  type StoredView
} from '@ext/dialect-sqlite/shared/family/viewSources';
import type { SQLiteAdapter } from './SQLiteAdapter';

export interface SQLiteAdapterDmlMixin {
  updateRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }>;
  deleteRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }>;
  insertRow(
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }>;
  buildEditabilityContext(
    fields: FieldInfo[],
    databaseContext?: string,
    sql?: string
  ): Promise<EditabilityContext>;
}

function storedViews(db: Database.Database): StoredView[] {
  const schemas = db.pragma('database_list') as { name: string }[];
  return schemas.flatMap(
    ({ name }) =>
      db
        .prepare(
          `SELECT name, sql FROM ${quoteSqliteIdent(name)}.sqlite_master WHERE type = 'view' AND sql IS NOT NULL`
        )
        .all() as StoredView[]
  );
}

export const sqliteAdapterDmlMixin: SQLiteAdapterDmlMixin = {
  async updateRow(
    this: SQLiteAdapter,
    _database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${table}`);
    }
    const db = this.requireDb();
    const setClauses = Object.keys(columnValues)
      .map(k => `"${k}" = ?`)
      .join(', ');
    const whereClauses = Object.keys(pkValues)
      .map(k => `"${k}" = ?`)
      .join(' AND ');
    const sql = `UPDATE "${table}" SET ${setClauses} WHERE ${whereClauses}`;
    const params = [...Object.values(columnValues), ...Object.values(pkValues)];
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = stmt.run(...toSqliteBindValues(params));
    return { affectedRows: info.changes };
  },

  async deleteRow(
    this: SQLiteAdapter,
    _database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${table}`);
    }
    const db = this.requireDb();
    const whereClauses = Object.keys(pkValues)
      .map(k => `"${k}" = ?`)
      .join(' AND ');
    const sql = `DELETE FROM "${table}" WHERE ${whereClauses}`;
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = stmt.run(...toSqliteBindValues(Object.values(pkValues)));
    return { affectedRows: info.changes };
  },

  async insertRow(
    this: SQLiteAdapter,
    _database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }> {
    const db = this.requireDb();
    const cols = Object.keys(columnValues)
      .map(k => `"${k}"`)
      .join(', ');
    const placeholders = Object.keys(columnValues)
      .map(() => '?')
      .join(', ');
    const sql = `INSERT INTO "${table}" (${cols}) VALUES (${placeholders})`;
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = stmt.run(...toSqliteBindValues(Object.values(columnValues)));
    return {
      affectedRows: info.changes,
      insertId: normalizeInsertId(info.lastInsertRowid)
    };
  },

  async buildEditabilityContext(
    this: SQLiteAdapter,
    fields: FieldInfo[],
    databaseContext?: string,
    sql?: string
  ): Promise<EditabilityContext> {
    const db = this.requireDb();
    const tableKeys = new Set<string>();
    for (const f of fields) {
      if (f.orgTable && !f.isExpression) {
        tableKeys.add(f.orgTable);
      }
    }

    const tables: Record<string, TableEditContext> = {};
    const tableTypes: Record<string, Record<string, string>> = {};
    const tableDefaults: Record<string, Record<string, ColumnDefault>> = {};

    for (const tbl of tableKeys) {
      // PRAGMA table_xinfo adds `hidden` (2 = VIRTUAL generated, 3 = STORED generated) on top
      // of table_info's cid/name/type/notnull/dflt_value/pk.
      let rows: Array<{
        name: string;
        type: string;
        pk: number;
        hidden: number;
        dflt_value: string | null;
      }> = [];
      try {
        rows = db.prepare(`PRAGMA table_xinfo("${tbl}")`).all() as Array<{
          name: string;
          type: string;
          pk: number;
          hidden: number;
          dflt_value: string | null;
        }>;
      } catch {
        // Table info query failed — table might not exist
      }

      const pkRows = rows.filter(r => r.pk > 0);
      const pkColumns = pkRows.map(r => r.name);
      // Generated columns (VIRTUAL/STORED) can never be written.
      const generatedColumns = new Set(rows.filter(r => r.hidden >= 2).map(r => r.name));

      // In SQLite, a single-column INTEGER PRIMARY KEY is always a rowid alias
      // (auto-increments even without the AUTOINCREMENT keyword)
      const autoIncrementColumns = new Set<string>(
        pkRows.length === 1 && /integer/i.test(pkRows[0].type) ? [pkRows[0].name] : []
      );

      const typeMap: Record<string, string> = {};
      rows.forEach(r => {
        typeMap[r.name] = r.type || 'TEXT';
      });
      tableTypes[tbl] = typeMap;

      const defaults: Record<string, ColumnDefault> = {};
      for (const r of rows) {
        if (
          r.hidden >= 2 ||
          r.dflt_value === null ||
          r.dflt_value === undefined ||
          /^null$/i.test(r.dflt_value.trim())
        )
          continue;
        defaults[r.name] = { defaultValue: literalColumnDefault(r.dflt_value) };
      }
      tableDefaults[tbl] = defaults;

      // In SQLite, the "database" is generally the file name or 'main'
      const dbName = databaseContext || (this.filePath ? basename(this.filePath) : 'main');

      // Check if every PK column is present in the result set for this table
      const pkInResult =
        pkColumns.length > 0 &&
        pkColumns.every(pk => fields.some(f => f.orgTable === tbl && f.orgName === pk));

      tables[tbl] = {
        database: dbName,
        pkColumns,
        pkInResult,
        autoIncrementColumns,
        generatedColumns
      };
    }

    // Annotate each field with editability and enrich type definitions
    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = ctx?.pkColumns.includes(field.orgName) ?? false;
      field.isAutoIncrement = ctx?.autoIncrementColumns?.has(field.orgName) ?? false;
      // Generated columns (VIRTUAL/STORED) are computed — committing an edit to one is a
      // SQLite runtime error, so they're read-only in the grid.
      const isGenerated = ctx?.generatedColumns?.has(field.orgName) ?? false;
      field.isEditable = (ctx?.pkInResult ?? false) && !isGenerated;
      if (isGenerated) field.isGenerated = true;

      // Enrich type (e.g. detailed enum or char definition)
      const columnDefault = tableDefaults[field.orgTable]?.[field.orgName];
      if (columnDefault) {
        field.hasDefault = true;
        if (columnDefault.defaultValue !== undefined)
          field.defaultValue = columnDefault.defaultValue;
      }

      const exactType = tableTypes[field.orgTable]?.[field.orgName];
      if (exactType) {
        field.type = exactType;
      }
    }

    if (sql && readsThroughUnclearView(sql, Object.keys(tables), storedViews(db))) {
      for (const table of Object.values(tables)) {
        table.pkInResult = false;
        table.readOnlyReason ??=
          'The query reads a view that puts several rows together, so a cell cannot be tied to one row.';
      }
      for (const field of fields) field.isEditable = false;
    }

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = tableKeys.size > 1;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
