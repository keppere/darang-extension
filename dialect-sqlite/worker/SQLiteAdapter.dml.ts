// ──────────────────────────────────────────────
// SQLiteAdapter — Row-level DML and editability metadata.
// ──────────────────────────────────────────────

import type Database from 'better-sqlite3';
import { toNativeBindValues } from '@ext/dialect-sqlite/shared/family/sqliteBind';
import { normalizeInsertId } from './SQLiteAdapter.query';
import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import { literalColumnDefault, type ColumnDefault } from '@shared/utils/columnDefault';
import { quoteSqliteIdent } from '@ext/dialect-sqlite/shared/family/sqliteTokens';
import {
  tablesReadTwiceUnseen,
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
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${table}`);
    }
    const db = this.requireDb();
    const setClauses = Object.keys(columnValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(', ');
    const whereClauses = Object.keys(pkValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(' AND ');
    const sql = `UPDATE ${this.qualify(database, table)} SET ${setClauses} WHERE ${whereClauses}`;
    const params = [...Object.values(columnValues), ...Object.values(pkValues)];
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = this.explainingLocks(() => stmt.run(...toNativeBindValues(params)));
    return { affectedRows: info.changes };
  },

  async deleteRow(
    this: SQLiteAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${table}`);
    }
    const db = this.requireDb();
    const whereClauses = Object.keys(pkValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(' AND ');
    const sql = `DELETE FROM ${this.qualify(database, table)} WHERE ${whereClauses}`;
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = this.explainingLocks(() =>
      stmt.run(...toNativeBindValues(Object.values(pkValues)))
    );
    return { affectedRows: info.changes };
  },

  async insertRow(
    this: SQLiteAdapter,
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }> {
    const db = this.requireDb();
    const cols = Object.keys(columnValues)
      .map(k => this.quoteIdentifier(k))
      .join(', ');
    const placeholders = Object.keys(columnValues)
      .map(() => '?')
      .join(', ');
    const sql = `INSERT INTO ${this.qualify(database, table)} (${cols}) VALUES (${placeholders})`;
    const stmt = db.prepare(sql);
    stmt.safeIntegers(true);
    const info = this.explainingLocks(() =>
      stmt.run(...toNativeBindValues(Object.values(columnValues)))
    );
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
    // The engine names the database of each column, so a query on an attached one is not taken for the file's own table.
    const tableDatabases = new Map<string, Set<string>>();
    for (const f of fields) {
      if (f.orgTable && !f.isExpression) {
        const databases = tableDatabases.get(f.orgTable) ?? new Set();
        tableDatabases.set(
          f.orgTable,
          databases.add(this.schemaFor(f.database ?? databaseContext))
        );
      }
    }

    const tables: Record<string, TableEditContext> = {};
    const tableTypes: Record<string, Record<string, string>> = {};
    const tableDefaults: Record<string, Record<string, ColumnDefault>> = {};

    for (const [tbl, databases] of tableDatabases) {
      const [schema] = databases;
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
        rows = db
          .prepare(
            `PRAGMA ${this.quoteIdentifier(schema)}.table_xinfo(${this.quoteIdentifier(tbl)})`
          )
          .all() as Array<{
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

      // Check if every PK column is present in the result set for this table
      const isAmbiguous = databases.size > 1;
      const pkInResult =
        !isAmbiguous &&
        pkColumns.length > 0 &&
        pkColumns.every(pk =>
          fields.some(f => f.orgTable === tbl && f.orgName === pk && !f.isExpression)
        );

      tables[tbl] = {
        database: schema,
        pkColumns,
        pkInResult,
        autoIncrementColumns,
        generatedColumns,
        ...(isAmbiguous && {
          readOnlyReason: `The query reads ${tbl} from more than one database, so a cell cannot be tied to one row.`
        }),
        ...(schema === 'temp' &&
          rows.length === 0 && {
            readOnlyReason: `${tbl} is a temporary table of the query tab. Change its rows with SQL in that tab.`
          })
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

    const readTwice = sql ? tablesReadTwiceUnseen(sql, Object.keys(tables), storedViews(db)) : [];
    for (const name of readTwice) {
      tables[name].pkInResult = false;
      tables[name].readOnlyReason ??=
        `The query can read ${name} more than once through a view or a subquery, so a cell cannot be tied to one row.`;
      for (const field of fields) if (field.orgTable === name) field.isEditable = false;
    }

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = tableDatabases.size > 1;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
