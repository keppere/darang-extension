// ──────────────────────────────────────────────
// D1Adapter — Row-level DML and editability metadata.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import { literalColumnDefault, type ColumnDefault } from '@shared/utils/columnDefault';
import { requireChange } from './changeGuard';
import type { D1Adapter } from './D1Adapter';

export interface D1AdapterDmlMixin {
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
  ): Promise<{ affectedRows: number; insertId?: number }>;
  buildEditabilityContext(
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext>;
}

function describeKey(pkValues: Record<string, unknown>): string {
  return Object.entries(pkValues)
    .map(([name, value]) => `${name} = ${value instanceof Uint8Array ? 'a BLOB' : String(value)}`)
    .join(', ');
}

export const d1AdapterDmlMixin: D1AdapterDmlMixin = {
  async updateRow(
    this: D1Adapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${table}`);
    }
    const setClauses = Object.keys(columnValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(', ');
    const whereClauses = Object.keys(pkValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(' AND ');
    const sql = `UPDATE ${this.quoteIdentifier(table)} SET ${setClauses} WHERE ${whereClauses}`;
    const params = [...Object.values(columnValues), ...Object.values(pkValues)];

    if (this.inTransaction) {
      this.bufferWrite(database, sql, params);
      this.bufferWrite(
        database,
        requireChange(
          `The row ${describeKey(pkValues)} in ${table} no longer exists, or its key was changed. Refresh to see the current data.`
        ),
        []
      );
      // The count is known only when commit() has sent it, and the guard refuses a save that changes no row.
      return { affectedRows: 1 };
    }

    const [result] = await this.execute(database, sql, params);
    return { affectedRows: result?.meta?.changes ?? 0 };
  },

  async deleteRow(
    this: D1Adapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${table}`);
    }
    const whereClauses = Object.keys(pkValues)
      .map(k => `${this.quoteIdentifier(k)} = ?`)
      .join(' AND ');
    const sql = `DELETE FROM ${this.quoteIdentifier(table)} WHERE ${whereClauses}`;
    const params = Object.values(pkValues);

    if (this.inTransaction) {
      this.bufferWrite(database, sql, params);
      return { affectedRows: 1 };
    }

    const [result] = await this.execute(database, sql, params);
    return { affectedRows: result?.meta?.changes ?? 0 };
  },

  async insertRow(
    this: D1Adapter,
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number }> {
    const cols = Object.keys(columnValues)
      .map(k => this.quoteIdentifier(k))
      .join(', ');
    const placeholders = Object.keys(columnValues)
      .map(() => '?')
      .join(', ');
    const sql = `INSERT INTO ${this.quoteIdentifier(table)} (${cols}) VALUES (${placeholders})`;
    const params = Object.values(columnValues);

    if (this.inTransaction) {
      this.bufferWrite(database, sql, params);
      // insertId (rowid) isn't known until commit() actually sends the INSERT.
      return { affectedRows: 1, insertId: undefined };
    }

    const [result] = await this.execute(database, sql, params);
    return {
      affectedRows: result?.meta?.changes ?? 0,
      // A rounded key would lead the next edit to another row.
      insertId: Number.isSafeInteger(result?.meta?.last_row_id)
        ? result.meta?.last_row_id
        : undefined
    };
  },

  async buildEditabilityContext(
    this: D1Adapter,
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext> {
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
      let rows: Array<{
        name: string;
        type: string;
        pk: number;
        hidden: number;
        dflt_value: string | null;
      }> = [];
      try {
        const [result] = await this.execute(
          databaseContext,
          `PRAGMA table_xinfo(${this.quoteIdentifier(tbl)})`
        );
        rows = (result?.results ?? []) as Array<{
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
      // Generated columns (hidden 2/3) are never writable.
      const generatedColumns = new Set(rows.filter(r => r.hidden >= 2).map(r => r.name));

      // In SQLite/D1, a single-column INTEGER PRIMARY KEY is always a rowid alias
      // (auto-increments even without the AUTOINCREMENT keyword)
      const autoIncrementColumns = new Set<string>(
        pkRows.length === 1 && /integer/i.test(pkRows[0].type) ? [pkRows[0].name] : []
      );

      const typeMap: Record<string, string> = {};
      rows.forEach(r => {
        typeMap[r.name] = r.type || 'ANY';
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

      const dbName = databaseContext || this.defaultDatabaseName() || 'main';

      const roundedField = fields.find(f => f.isLossy);
      const pkInResult =
        !roundedField &&
        pkColumns.length > 0 &&
        pkColumns.every(pk => fields.some(f => f.orgTable === tbl && f.orgName === pk));

      tables[tbl] = {
        database: dbName,
        pkColumns,
        pkInResult,
        autoIncrementColumns,
        generatedColumns,
        ...(roundedField?.lossyReason && { readOnlyReason: roundedField.lossyReason })
      };
    }

    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = ctx?.pkColumns.includes(field.orgName) ?? false;
      field.isAutoIncrement = ctx?.autoIncrementColumns?.has(field.orgName) ?? false;
      const isGenerated = ctx?.generatedColumns?.has(field.orgName) ?? false;
      field.isEditable = (ctx?.pkInResult ?? false) && !isGenerated;
      if (isGenerated) field.isGenerated = true;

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

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = tableKeys.size > 1;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
