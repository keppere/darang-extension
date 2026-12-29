// ──────────────────────────────────────────────
// MSSQLAdapter.dml.ts — Row-level editability metadata for SQL Server.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { resolveSchema, resolvePhysicalDatabase } from './MSSQLAdapter.schema';
import { numberOrText } from './mssqlExactRead';
import { tokenize } from '@host/shared/sql';
import { literalColumnDefault } from '@shared/utils/columnDefault';

export interface MSSQLAdapterDmlMixin {
  updateRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number }>;
  deleteRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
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

/**
 * Determines whether a query batch is eligible for column origin enrichment
 * via sys.dm_exec_describe_first_result_set (D8).
 *
 * Requirements:
 * - Plain single SELECT or WITH statement
 * - No INTO (e.g. SELECT ... INTO #t or INTO real_table)
 * - No '#' or '##' temp-table identifiers
 * - No EXEC / EXECUTE calls
 * - No DDL/DML write statements or control flow
 * - No multiple statements (a single trailing semicolon is allowed)
 */
export function isEligibleForDescribeFirstResultSet(sql: string): boolean {
  if (!sql || typeof sql !== 'string') return false;

  const rawTokens = tokenize(sql, 'mssql');
  const tokens = rawTokens.filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  if (tokens.length === 0) return false;

  const first = tokens[0].value.toLowerCase();
  if (first !== 'select' && first !== 'with') return false;

  const bannedKeywords = new Set([
    'into',
    'exec',
    'execute',
    'insert',
    'update',
    'delete',
    'merge',
    'create',
    'alter',
    'drop',
    'truncate',
    'declare',
    'set',
    'go'
  ]);

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const val = t.value.toLowerCase();

    // Reject temp table identifiers
    if (t.value.startsWith('#')) {
      return false;
    }

    if (bannedKeywords.has(val)) {
      return false;
    }

    // Only allow trailing semicolon at the very end of the batch
    if (t.value === ';' && i < tokens.length - 1) {
      return false;
    }
  }

  return true;
}

/**
 * A VARCHAR/CHAR column stores text in its collation's code page. SQL Server silently replaces any character
 * outside it with "?" (a CJK or emoji string in a Latin1 column becomes "???"), which on a grid edit looks like
 * a successful save of the typed text. Ask the server whether the value survives the column's own conversion
 * and refuse the write if it does not. Plain ASCII always survives, so it costs no round trip.
 */
async function assertStorable(
  adapter: MSSQLAdapter,
  database: string,
  table: string,
  columns: Map<string, { type: string; collation?: string }>,
  values: Array<[string, unknown]>
): Promise<void> {
  for (const [name, value] of values) {
    if (typeof value !== 'string' || !/[\u0080-\uFFFF]/.test(value)) continue;
    // SQL Server names are case-insensitive: a grid edit may carry the column in another case.
    const info = columns.get(name) ?? columns.get(name.toLowerCase());
    if (!info) continue;
    const base = info.type.trim().toLowerCase().split('(')[0];
    if (base !== 'varchar' && base !== 'char' && base !== 'text') continue;
    const collate =
      info.collation && /^[A-Za-z0-9_]+$/.test(info.collation) ? ` COLLATE ${info.collation}` : '';
    const res = await adapter.query<{ lossy: number }>(
      `SELECT CASE WHEN @__p1 COLLATE Latin1_General_BIN2 = CAST(CONVERT(VARCHAR(MAX), @__p1${collate}) AS NVARCHAR(MAX)) COLLATE Latin1_General_BIN2 THEN 0 ELSE 1 END AS lossy;`,
      [value],
      resolvePhysicalDatabase(database)
    );
    if (Number(res.rows[0]?.lossy) === 1) {
      throw new Error(
        `Column "${name}" of ${table} is ${info.type.toUpperCase()}: it cannot store some of these characters and SQL Server would silently replace them with "?". Use an NVARCHAR column for Unicode text, or remove those characters.`
      );
    }
  }
}

/**
 * A NULL has no value to infer a type from, so it would be bound as nvarchar. SQL Server converts that to
 * every column type except the binary family (Msg 257), so those NULLs carry the column's declared type. Other
 * types stay untyped on purpose: tedious cannot bind xml/geography/hierarchyid parameters at all.
 */
function nullParamType(columnType: string | undefined): string | undefined {
  const base = columnType?.trim().toLowerCase().split('(')[0];
  return base === 'varbinary' || base === 'binary' || base === 'image' ? columnType : undefined;
}

/**
 * Text typed into a binary column arrives as a string, which SQL Server will not convert to varbinary
 * (Msg 257). Hex text (`0xCAFE`) is the way binary values are shown and typed, so turn it into bytes. The grid sends
 * bytes, which are no Buffer any more after the way between processes.
 */
function coerceBinary(columnType: string | undefined, value: unknown): unknown {
  const base = columnType?.trim().toLowerCase().split('(')[0];
  if (base !== 'varbinary' && base !== 'binary' && base !== 'image') return value;
  if (typeof value === 'string') {
    const m = value.trim().match(/^0x((?:[0-9a-f]{2})*)$/i);
    return m ? Buffer.from(m[1], 'hex') : value;
  }
  return typeof value === 'object' && value !== null ? Buffer.from(value as Uint8Array) : value;
}

const EXACT_KEY_TYPES = /^(decimal|numeric|money|smallmoney|datetime2|time|datetimeoffset)\b/i;

/**
 * How a key value is compared with its column. The driver would round these types when it binds them, so the server
 * converts the exact text itself: a rounded key matches another row, or none.
 */
function keyMatch(
  declared: string | undefined,
  value: unknown,
  parameter: string
): { sql: string; value: unknown; type: string | undefined } {
  const isText = typeof value === 'string' || typeof value === 'number';
  if (declared && isText && EXACT_KEY_TYPES.test(declared.trim())) {
    return { sql: `CAST(${parameter} AS ${declared})`, value: String(value), type: undefined };
  }
  return { sql: parameter, value: coerceBinary(declared, value), type: declared };
}

export const mssqlAdapterDmlMixin: MSSQLAdapterDmlMixin = {
  async updateRow(
    this: MSSQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    _options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number }> {
    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${database}.${table}`);
    }

    const colEntries = Object.entries(columnValues);
    if (colEntries.length === 0) {
      return { affectedRows: 0 };
    }

    const schema = resolveSchema(database);
    const tbl = this.quoteIdentifier(table);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;

    const columns = await this.getColumns(database, table, schema);
    const colTypeMap = new Map<string, string>();
    for (const col of columns) {
      colTypeMap.set(col.name, col.type);
      colTypeMap.set(col.name.toLowerCase(), col.type);
    }
    await assertStorable(
      this,
      database,
      table,
      new Map(
        columns.flatMap(c => {
          const info = { type: c.type, collation: c.collation };
          return [
            [c.name, info],
            [c.name.toLowerCase(), info]
          ] as Array<[string, typeof info]>;
        })
      ),
      colEntries
    );

    let paramIndex = 1;
    const setClauses: string[] = [];
    const whereClauses: string[] = [];
    const params: unknown[] = [];
    const paramTypes: (string | undefined)[] = [];

    for (const [col, val] of colEntries) {
      setClauses.push(`${this.quoteIdentifier(col)} = @__p${paramIndex++}`);
      const declared = colTypeMap.get(col) ?? colTypeMap.get(col.toLowerCase());
      params.push(coerceBinary(declared, val));
      // Text and numbers are bound untyped (the server converts them exactly), but a NULL has no value to
      // infer a type from and would go out as nvarchar, which SQL Server will not convert to varbinary.
      paramTypes.push(val === null ? nullParamType(declared) : undefined);
    }

    for (const [pkCol, pkVal] of pkEntries) {
      const declared = colTypeMap.get(pkCol) ?? colTypeMap.get(pkCol.toLowerCase());
      const key = keyMatch(declared, pkVal, `@__p${paramIndex++}`);
      whereClauses.push(`${this.quoteIdentifier(pkCol)} = ${key.sql}`);
      params.push(key.value);
      paramTypes.push(key.type);
    }

    const sql = `UPDATE ${schemaAndTable} SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}`;
    const result = await this.query(
      sql,
      params,
      resolvePhysicalDatabase(database),
      undefined,
      undefined,
      undefined,
      undefined,
      { paramTypes }
    );

    return { affectedRows: result.affectedRows ?? 0 };
  },

  async deleteRow(
    this: MSSQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    _options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number }> {
    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${database}.${table}`);
    }

    const schema = resolveSchema(database);
    const tbl = this.quoteIdentifier(table);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;

    const columns = await this.getColumns(database, table, schema);
    const colTypeMap = new Map<string, string>();
    for (const col of columns) {
      colTypeMap.set(col.name, col.type);
      colTypeMap.set(col.name.toLowerCase(), col.type);
    }

    let paramIndex = 1;
    const whereClauses: string[] = [];
    const params: unknown[] = [];
    const paramTypes: (string | undefined)[] = [];

    for (const [pkCol, pkVal] of pkEntries) {
      const declared = colTypeMap.get(pkCol) ?? colTypeMap.get(pkCol.toLowerCase());
      const key = keyMatch(declared, pkVal, `@__p${paramIndex++}`);
      whereClauses.push(`${this.quoteIdentifier(pkCol)} = ${key.sql}`);
      params.push(key.value);
      paramTypes.push(key.type);
    }

    const sql = `DELETE FROM ${schemaAndTable} WHERE ${whereClauses.join(' AND ')}`;
    const result = await this.query(
      sql,
      params,
      resolvePhysicalDatabase(database),
      undefined,
      undefined,
      undefined,
      undefined,
      { paramTypes }
    );

    return { affectedRows: result.affectedRows ?? 0 };
  },

  async insertRow(
    this: MSSQLAdapter,
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }> {
    const schema = resolveSchema(database);
    const tbl = this.quoteIdentifier(table);
    const schemaAndTable = schema ? `${this.quoteIdentifier(schema)}.${tbl}` : tbl;

    const [columns, pkColumns] = await Promise.all([
      this.getColumns(database, table, schema),
      this.getPrimaryKeys(database, table, schema)
    ]);

    const colMap = new Map<string, (typeof columns)[0]>();
    for (const col of columns) {
      colMap.set(col.name, col);
    }

    const colEntries = Object.entries(columnValues).filter(([, v]) => v !== undefined);
    await assertStorable(
      this,
      database,
      table,
      new Map(columns.map(c => [c.name, { type: c.type, collation: c.collation }])),
      colEntries
    );
    let hasExplicitIdentity = false;
    const insertCols: string[] = [];
    const placeholders: string[] = [];
    const params: unknown[] = [];
    const paramTypes: (string | undefined)[] = [];
    let paramIndex = 1;

    for (const [colName, val] of colEntries) {
      const colInfo = colMap.get(colName);
      if (colInfo) {
        // Computed columns are generated by the server and cannot be inserted
        if (colInfo.isGenerated) {
          continue;
        }
        // SQL Server rejects values for rowversion / timestamp columns
        const baseType = colInfo.type.trim().toLowerCase().split('(')[0];
        if (baseType === 'rowversion' || baseType === 'timestamp') {
          continue;
        }
        // Identity columns: omitted by default unless caller explicitly provided a non-null value
        if (colInfo.isAutoIncrement) {
          if (val !== null) {
            hasExplicitIdentity = true;
          } else {
            continue;
          }
        }
      }

      insertCols.push(this.quoteIdentifier(colName));
      placeholders.push(`@__p${paramIndex++}`);
      params.push(coerceBinary(colInfo?.type, val));
      paramTypes.push(val === null ? nullParamType(colInfo?.type) : undefined);
    }

    const pkDefList: string[] = [];
    const pkOutputList: string[] = [];
    if (pkColumns.length > 0) {
      for (const pkName of pkColumns) {
        const colInfo = colMap.get(pkName);
        const declType = colInfo?.type || 'NVARCHAR(MAX)';
        pkDefList.push(`${this.quoteIdentifier(pkName)} ${declType}`);
        pkOutputList.push(`INSERTED.${this.quoteIdentifier(pkName)}`);
      }
    }

    const innerStatements: string[] = [];
    if (pkColumns.length > 0) {
      innerStatements.push(`DECLARE @out TABLE (${pkDefList.join(', ')});`);
    }

    if (insertCols.length > 0) {
      const outputClause =
        pkColumns.length > 0 ? ` OUTPUT ${pkOutputList.join(', ')} INTO @out` : '';
      innerStatements.push(
        `INSERT INTO ${schemaAndTable} (${insertCols.join(', ')})${outputClause} VALUES (${placeholders.join(', ')});`
      );
    } else {
      const outputClause =
        pkColumns.length > 0 ? ` OUTPUT ${pkOutputList.join(', ')} INTO @out` : '';
      innerStatements.push(`INSERT INTO ${schemaAndTable}${outputClause} DEFAULT VALUES;`);
    }

    if (pkColumns.length > 0) {
      innerStatements.push(`SELECT * FROM @out;`);
    }

    const statements: string[] = [];
    if (hasExplicitIdentity) {
      // Only one table per session may have IDENTITY_INSERT ON at a time in SQL Server — if a
      // later insert on a *different* table finds it still ON here (e.g. this table's INSERT
      // violated a constraint), every subsequent identity insert on this pooled connection fails
      // until it happens to be recycled. TRY/CATCH guarantees OFF runs in the failure path too,
      // then re-throws so the caller still sees the real error.
      statements.push(`SET IDENTITY_INSERT ${schemaAndTable} ON;`);
      statements.push('BEGIN TRY');
      statements.push(...innerStatements);
      statements.push('END TRY');
      statements.push('BEGIN CATCH');
      statements.push(`  SET IDENTITY_INSERT ${schemaAndTable} OFF;`);
      statements.push('  THROW;');
      statements.push('END CATCH;');
      statements.push(`SET IDENTITY_INSERT ${schemaAndTable} OFF;`);
    } else {
      statements.push(...innerStatements);
    }

    const sql = statements.join('\n');
    const result = await this.query(
      sql,
      params,
      resolvePhysicalDatabase(database),
      undefined,
      undefined,
      undefined,
      undefined,
      { paramTypes }
    );

    let insertId: number | string | undefined;
    if (pkColumns.length === 1 && result.rows && result.rows.length > 0) {
      const firstRow = result.rows[0];
      const pkCol = pkColumns[0];
      const rawVal = firstRow[pkCol] ?? Object.values(firstRow)[0];
      if (typeof rawVal === 'number') {
        insertId = isNaN(rawVal) ? undefined : rawVal;
      } else if (typeof rawVal === 'bigint' || typeof rawVal === 'string') {
        const text = String(rawVal);
        // A longer number stays text: rounded, it would be the key of another row.
        insertId = /^-?\d+$/.test(text) ? numberOrText(text) : text;
      }
    }

    const affectedRows =
      result.affectedRows !== undefined
        ? result.affectedRows
        : result.rows && result.rows.length > 0
          ? 1
          : 0;

    return { affectedRows, insertId };
  },
  async buildEditabilityContext(
    this: MSSQLAdapter,
    fields: FieldInfo[],
    databaseContext?: string,
    sql?: string
  ): Promise<EditabilityContext> {
    const fallback: EditabilityContext = {
      canEdit: false,
      canInsert: false,
      isJoinQuery: false,
      tables: {}
    };

    // If fields are not yet enriched with origin metadata, try to enrich them
    // using the last executed query on this adapter if it is eligible.
    // Describe the SQL the caller says produced these fields. `lastQuerySql` is adapter-wide state that
    // any concurrent query (tree/metadata loads, another tab) overwrites, so it is only a fallback.
    const describeSql = sql ?? this.lastQuerySql;
    if (
      !fields.some(f => f.orgTable) &&
      describeSql &&
      isEligibleForDescribeFirstResultSet(describeSql)
    ) {
      try {
        const describeRows = await this.describeFirstResultSet(describeSql, databaseContext);
        if (describeRows && describeRows.length === fields.length) {
          this.enrichFieldsWithDescribe(
            fields,
            describeRows,
            databaseContext ? resolvePhysicalDatabase(databaseContext) : this.defaultDatabase
          );
        }
      } catch {
        // Any failure falls back to read-only without throwing
        for (const f of fields) f.isEditable = false;
        return fallback;
      }
    }

    const tableKeys = new Set<string>();
    for (const f of fields) {
      if (f.orgTable && f.database && !f.isExpression) {
        tableKeys.add(`${f.database}\x00${f.orgTable}`);
      }
    }

    if (tableKeys.size === 0) {
      for (const f of fields) f.isEditable = false;
      return fallback;
    }

    const tables: Record<string, TableEditContext> = {};

    for (const key of tableKeys) {
      const [schema, tbl] = key.split('\x00');

      let pkColumns: string[] = [];
      try {
        pkColumns = await this.getPrimaryKeys(databaseContext || schema, tbl, schema);
      } catch {
        // Fall back to key columns flagged by describe metadata
        pkColumns = fields
          .filter(f => f.orgTable === tbl && f.database === schema && f.isPrimaryKey)
          .map(f => f.orgName!);
      }

      // If no primary key was found, check if describe metadata marked unique key columns
      if (pkColumns.length === 0) {
        const ukColumns = fields
          .filter(f => f.orgTable === tbl && f.database === schema && f.isPrimaryKey)
          .map(f => f.orgName!);
        if (ukColumns.length > 0) {
          pkColumns = ukColumns;
        }
      }

      const pkInResult =
        pkColumns.length > 0 &&
        pkColumns.every(pk =>
          fields.some(f => f.orgTable === tbl && f.database === schema && f.orgName === pk)
        );

      tables[tbl] = { database: schema, pkColumns, pkInResult };
    }

    // Columns with a DEFAULT: a new grid row leaves them unset so the database fills them in, and the
    // "required" check must not ask for a value the default already supplies.
    for (const [tbl, tctx] of Object.entries(tables)) {
      try {
        // tctx.database is the SCHEMA the column came from, never a database name.
        const cols = await this.getColumns(
          databaseContext || this.defaultDatabase,
          tbl,
          tctx.database
        );
        const withDefault = new Map(
          cols
            .filter(c => c.defaultConstraintName || (c.defaultValue ?? '') !== '')
            .map(c => [c.name.toLowerCase(), literalColumnDefault(c.defaultValue)] as const)
        );
        for (const f of fields) {
          if (
            f.orgTable === tbl &&
            f.database === tctx.database &&
            f.orgName &&
            withDefault.has(f.orgName.toLowerCase())
          ) {
            f.hasDefault = true;
            const literal = withDefault.get(f.orgName.toLowerCase());
            if (literal !== undefined) f.defaultValue = literal;
          }
        }
      } catch {
        // without the flag the grid behaves as before
      }
    }

    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }

      // Preserve non-editable flag on computed, identity, rowversion, or is_updateable=0 columns
      if (field.isEditable === false) {
        continue;
      }

      const ctx = tables[field.orgTable];
      if (!ctx || !ctx.pkInResult) {
        field.isEditable = false;
        continue;
      }

      if (ctx.pkColumns.includes(field.orgName)) {
        field.isPrimaryKey = true;
      }

      field.isEditable = true;
    }

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = tableKeys.size > 1;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
