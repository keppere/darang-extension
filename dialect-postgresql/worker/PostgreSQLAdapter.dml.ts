// ──────────────────────────────────────────────
// PostgreSQLAdapter — Row-level DML and editability metadata.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import {
  isNullColumnDefault,
  literalColumnDefault,
  type ColumnDefault
} from '@shared/utils/columnDefault';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';
import {
  canonicalizePostgresDataType,
  canonicalizePostgresType,
  parsePostgresFormatType
} from '@ext/dialect-postgresql/shared/postgresTypeParsing';

export interface PostgreSQLAdapterDmlMixin {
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

function resolveSchema(this: PostgreSQLAdapter, database: string): string {
  if (!database) return '';
  if (database.includes('::')) {
    return database.split('::')[1];
  }
  return this.physicalDatabases.has(database) ? 'public' : database;
}

export const postgresqlAdapterDmlMixin: PostgreSQLAdapterDmlMixin = {
  async updateRow(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${database}.${table}`);
    }

    const colEntries = Object.entries(columnValues);
    if (colEntries.length === 0) {
      return { affectedRows: 0 };
    }

    const tbl = this.quoteIdentifier(table);
    let paramIndex = 1;
    const setClause = colEntries
      .map(([k]) => `${this.quoteIdentifier(k)} = $${paramIndex++}`)
      .join(', ');

    const whereClauses: string[] = [];
    pkEntries.forEach(([k]) => {
      whereClauses.push(`${this.quoteIdentifier(k)} = $${paramIndex++}`);
    });

    const schema = resolveSchema.call(this, database);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;
    const sql = `UPDATE ${schemaAndTable} SET ${setClause} WHERE ${whereClauses.join(' AND ')}`;

    const params = [...colEntries.map(([, v]) => v), ...pkEntries.map(([, v]) => v)];
    const result = await this.query(sql, params, database);
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async deleteRow(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${database}.${table}`);
    }

    const tbl = this.quoteIdentifier(table);
    const whereClauses: string[] = [];
    const params: unknown[] = [];

    pkEntries.forEach(([k, v], idx) => {
      whereClauses.push(`${this.quoteIdentifier(k)} = $${idx + 1}`);
      params.push(v);
    });

    const schema = resolveSchema.call(this, database);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;
    const sql = `DELETE FROM ${schemaAndTable} WHERE ${whereClauses.join(' AND ')}`;
    const result = await this.query(sql, params, database);
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async insertRow(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number }> {
    const entries = Object.entries(columnValues).filter(([, v]) => v !== undefined);
    const tbl = this.quoteIdentifier(table);
    const schema = resolveSchema.call(this, database);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;

    if (entries.length === 0) {
      const sql = `INSERT INTO ${schemaAndTable} DEFAULT VALUES RETURNING *`;
      const result = await this.query(sql, [], database);
      const insertId = result.rows[0] ? Number(Object.values(result.rows[0])[0]) : undefined;
      return {
        affectedRows: result.affectedRows ?? 0,
        insertId: isNaN(Number(insertId)) ? undefined : insertId
      };
    }

    const cols = entries.map(([col]) => this.quoteIdentifier(col)).join(', ');
    const placeholders = entries.map((_, idx) => `$${idx + 1}`).join(', ');
    const params = entries.map(([, v]) => v);

    const sql = `INSERT INTO ${schemaAndTable} (${cols}) VALUES (${placeholders}) RETURNING *`;
    const result = await this.query(sql, params, database);

    let insertId: number | undefined;
    if (result.rows[0]) {
      const row = result.rows[0];
      if (row.id !== undefined && !isNaN(Number(row.id))) {
        insertId = Number(row.id);
      } else {
        const firstVal = Number(Object.values(row)[0]);
        if (!isNaN(firstVal)) insertId = firstVal;
      }
    }

    return {
      affectedRows: result.affectedRows ?? 0,
      insertId
    };
  },

  async buildEditabilityContext(
    this: PostgreSQLAdapter,
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext> {
    const tableKeys = new Set<string>();
    for (const f of fields) {
      if (f.orgTable && f.database && !f.isExpression) {
        tableKeys.add(`${f.database}\x00${f.orgTable}`);
      }
    }

    const tables: Record<string, TableEditContext> = {};
    const tableTypes: Record<string, Record<string, string>> = {};
    const tableGenerated: Record<string, Set<string>> = {};
    const tableDefaults: Record<string, Record<string, ColumnDefault>> = {};

    for (const key of tableKeys) {
      const [db, tbl] = key.split('\x00');

      const columnsSql = `
        SELECT
          column_name,
          data_type,
          udt_name,
          (
            SELECT pg_catalog.format_type(pa.atttypid, pa.atttypmod)
            FROM pg_catalog.pg_attribute pa
            JOIN pg_catalog.pg_class pc ON pc.oid = pa.attrelid
            JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
            WHERE pn.nspname = $1 AND pc.relname = $2 AND pa.attname = column_name
          ) AS format_type,
          (
            SELECT EXISTS (
              SELECT 1 FROM pg_index i
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey::int2[])
              JOIN pg_class c ON c.oid = i.indrelid
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary AND a.attname = column_name
            )
          ) AS is_primary,
          (
            column_default LIKE 'nextval(%'
            OR is_identity = 'YES'
          ) AS is_auto_increment,
          is_generated,
          identity_generation,
          column_default,
          is_identity
        FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2
      `;
      const colResult = await this.query<{
        column_name: string;
        data_type: string;
        udt_name: string;
        format_type: string | null;
        is_primary: boolean;
        is_auto_increment: boolean;
        is_generated?: string;
        identity_generation?: string | null;
        column_default?: string | null;
        is_identity?: string | null;
      }>(columnsSql, [db, tbl], databaseContext);

      const pkColumns = colResult.rows.filter(r => r.is_primary).map(r => r.column_name);

      // Track which PK columns are sequence-backed (SERIAL / identity)
      const autoIncrementColumns = new Set<string>(
        colResult.rows.filter(r => r.is_primary && r.is_auto_increment).map(r => r.column_name)
      );

      // The server rejects an UPDATE of a stored/virtual generated column, and of a
      // GENERATED ALWAYS identity column ("can only be updated to DEFAULT").
      const generatedColumns = new Set<string>(
        colResult.rows
          .filter(r => r.is_generated === 'ALWAYS' || r.identity_generation === 'ALWAYS')
          .map(r => r.column_name)
      );
      tableGenerated[tbl] = generatedColumns;

      const defaults: Record<string, ColumnDefault> = {};
      for (const r of colResult.rows) {
        if (generatedColumns.has(r.column_name)) continue;
        // `DEFAULT NULL` reports `NULL::text`: that is no default, as in the other dialects.
        const hasDefault =
          (r.column_default != null && !isNullColumnDefault(r.column_default)) ||
          r.is_identity === 'YES';
        if (hasDefault) {
          defaults[r.column_name] = { defaultValue: literalColumnDefault(r.column_default) };
        }
      }
      tableDefaults[tbl] = defaults;

      const typeMap: Record<string, string> = {};
      colResult.rows.forEach(r => {
        // information_schema generalizes enum/composite/domain columns to the literal string
        // 'USER-DEFINED' — udt_name carries the actual type name in that case, kept verbatim so
        // it still matches the user's CREATE TYPE name. Builtins come back in SQL-standard
        // spelling ("character varying", "timestamp without time zone") — canonicalize those to
        // the app's short names so the results grid agrees with the table editor.
        if (r.data_type === 'USER-DEFINED') {
          typeMap[r.column_name] = r.udt_name;
        } else if (r.data_type === 'ARRAY' && r.format_type) {
          // data_type is the useless literal 'ARRAY' for every array column — format_type
          // ("integer[]", "text[]", "character varying(50)[]") carries the real element type.
          const parsed = parsePostgresFormatType(r.format_type);
          typeMap[r.column_name] =
            canonicalizePostgresType(parsed.baseType) + (parsed.isArray ? '[]' : '');
        } else {
          typeMap[r.column_name] = canonicalizePostgresDataType(r.data_type);
        }
      });
      tableTypes[tbl] = typeMap;

      const pkInResult =
        pkColumns.length > 0 &&
        pkColumns.every(pk =>
          fields.some(f => f.orgTable === tbl && f.database === db && f.orgName === pk)
        );

      tables[tbl] = { database: db, pkColumns, pkInResult, autoIncrementColumns };
    }

    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = ctx?.pkColumns.includes(field.orgName) ?? false;
      field.isAutoIncrement = ctx?.autoIncrementColumns?.has(field.orgName) ?? false;
      const isGenerated = tableGenerated[field.orgTable]?.has(field.orgName) ?? false;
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
