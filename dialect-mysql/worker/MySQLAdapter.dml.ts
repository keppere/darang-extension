// ──────────────────────────────────────────────
// MySQLAdapter — Row-level DML and editability metadata.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import { mysqlLiteralColumnDefault, type ColumnDefault } from '@shared/utils/columnDefault';
import { isMysqlSpatialType, mysqlGeometrySql } from '../shared/mysqlValues';
import type { MySQLAdapter } from './MySQLAdapter';

export interface MySQLAdapterDmlMixin {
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
    databaseContext?: string
  ): Promise<EditabilityContext>;
}

/**
 * Coerces a value for a MySQL BIT column to an integer (number when <= Number.MAX_SAFE_INTEGER,
 * BigInt above it). Text from grid edits ('1' -> 1, '0' -> 0, '9007199254740993' -> 9007199254740993n)
 * is parsed so that MySQL does not receive raw string bytes which cause "Data too long for column".
 */
export function coerceBitDmlValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Math.trunc(val);
  if (typeof val === 'bigint') {
    return val <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(val) : val;
  }
  if (Buffer.isBuffer(val)) {
    let n = 0n;
    for (let i = 0; i < val.length; i++) {
      n = (n << 8n) | BigInt(val[i]);
    }
    return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    const bitMatch = trimmed.match(/^(?:b'([01]+)'|0b([01]+))$/i);
    if (bitMatch) {
      const bits = bitMatch[1] ?? bitMatch[2];
      const bigVal = BigInt('0b' + bits);
      return bigVal <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigVal) : bigVal;
    }
    if (/^(?:true|t)$/i.test(trimmed)) return 1;
    if (/^(?:false|f)$/i.test(trimmed)) return 0;
    const hexMatch = trimmed.match(/^0x([0-9a-f]+)$/i);
    if (hexMatch) {
      const bigVal = BigInt('0x' + hexMatch[1]);
      return bigVal <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigVal) : bigVal;
    }
    if (/^\d+$/.test(trimmed)) {
      const bigVal = BigInt(trimmed);
      return bigVal <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigVal) : bigVal;
    }
  }
  return val;
}

/** The lower-case type of each column whose values are not simply bound: BIT and the spatial ones. By lower-case column name. */
async function getSpecialColumnTypes(
  adapter: MySQLAdapter,
  database: string,
  table: string
): Promise<Map<string, string>> {
  const special = (rows: { name: string; type: string }[]) =>
    new Map(
      rows
        .filter(({ type }) => /^bit\b/i.test(type) || isMysqlSpatialType(type))
        .map(({ name, type }) => [name.toLowerCase(), type.toLowerCase()])
    );
  try {
    const res = await adapter.query<{ COLUMN_NAME: string; DATA_TYPE: string }>(
      'SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [database, table]
    );
    if (res.rows.length > 0) {
      return special(res.rows.map(r => ({ name: r.COLUMN_NAME, type: r.DATA_TYPE ?? '' })));
    }
  } catch {
    // Fall back to SHOW COLUMNS below
  }

  try {
    const db = adapter.quoteIdentifier(database);
    const tbl = adapter.quoteIdentifier(table);
    const res = await adapter.query<{ Field: string; Type: string }>(
      `SHOW COLUMNS FROM ${db}.${tbl}`
    );
    return special(res.rows.map(r => ({ name: r.Field, type: r.Type || '' })));
  } catch {
    // Table may not exist or cannot be inspected
    return new Map();
  }
}

const boundValue = (value: unknown, type: string | undefined): unknown =>
  type?.startsWith('bit') ? coerceBitDmlValue(value) : value;

/** How a value of a column is written: the SQL in its place, and what that SQL binds. */
function writtenValue(
  value: unknown,
  type: string | undefined
): { sql: string; params: unknown[] } {
  const geometry =
    typeof value === 'string' && isMysqlSpatialType(type) ? mysqlGeometrySql(value) : null;
  if (geometry !== null) return { sql: geometry, params: [] };
  return { sql: '?', params: [boundValue(value, type)] };
}

/** MariaDB reads a geometry it does not understand as NULL, without an error, and the save would delete the old value. */
async function assertGeometriesAreRead(
  adapter: MySQLAdapter,
  entries: [column: string, value: unknown][],
  types: Map<string, string>
): Promise<void> {
  if (!adapter.isMariaDB) return;
  const geometries = entries.flatMap(([column, value]) => {
    const { sql, params } = writtenValue(value, types.get(column.toLowerCase()));
    return params.length === 0 ? [{ column, value, sql }] : [];
  });
  if (geometries.length === 0) return;
  const { rows } = await adapter.query<Record<string, unknown>>(
    `SELECT ${geometries.map(({ sql }, i) => `${sql} IS NULL AS g${i}`).join(', ')}`
  );
  const wrong = geometries.find((_, i) => Number(rows[0]?.[`g${i}`]) === 1);
  if (wrong) {
    throw new Error(
      `"${String(wrong.value).slice(0, 100)}" is not a geometry the server can read, so ${wrong.column} was not written.`
    );
  }
}

export const mysqlAdapterDmlMixin: MySQLAdapterDmlMixin = {
  /**
   * Execute a single-cell UPDATE statement.
   * All identifiers are properly quoted to prevent injection.
   * newValue = null  →  SET col = NULL
   */
  async updateRow(
    this: MySQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    this.ensurePool();

    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${database}.${table}`);
    }

    const colEntries = Object.entries(columnValues);
    if (colEntries.length === 0) {
      return { affectedRows: 0 };
    }

    const types = await getSpecialColumnTypes(this, database, table);
    await assertGeometriesAreRead(this, colEntries, types);

    const db = this.quoteIdentifier(database);
    const tbl = this.quoteIdentifier(table);

    const written = colEntries.map(([k, v]) => writtenValue(v, types.get(k.toLowerCase())));
    const setClause = colEntries
      .map(([k], i) => `${this.quoteIdentifier(k)} = ${written[i].sql}`)
      .join(', ');
    const whereClause = pkEntries.map(([k]) => `${this.quoteIdentifier(k)} = ?`).join(' AND ');

    const sql = `UPDATE ${db}.${tbl} SET ${setClause} WHERE ${whereClause}`;
    const params: unknown[] = [
      ...written.flatMap(w => w.params),
      ...pkEntries.map(([k, v]) => boundValue(v, types.get(k.toLowerCase())))
    ];

    const result = await this.query(sql, params);
    return { affectedRows: result.affectedRows ?? 0 };
  },

  /**
   * Execute a single-row DELETE statement.
   * All identifiers are properly quoted to prevent injection.
   */
  async deleteRow(
    this: MySQLAdapter,
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }> {
    this.ensurePool();

    const pkEntries = Object.entries(pkValues);
    if (pkEntries.length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${database}.${table}`);
    }

    const types = await getSpecialColumnTypes(this, database, table);

    const db = this.quoteIdentifier(database);
    const tbl = this.quoteIdentifier(table);

    const whereClause = pkEntries.map(([k]) => `${this.quoteIdentifier(k)} = ?`).join(' AND ');

    const sql = `DELETE FROM ${db}.${tbl} WHERE ${whereClause} LIMIT 1`;
    const params: unknown[] = pkEntries.map(([k, v]) => boundValue(v, types.get(k.toLowerCase())));

    const result = await this.query(sql, params);
    return { affectedRows: result.affectedRows ?? 0 };
  },

  /**
   * Insert a new row into the given table.
   * Only the columns present in columnValues are included in the INSERT statement;
   * absent columns will use the database default (or NULL if not specified).
   */
  async insertRow(
    this: MySQLAdapter,
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }> {
    this.ensurePool();

    const entries = Object.entries(columnValues).filter(([, v]) => v !== undefined);

    if (entries.length === 0) {
      // INSERT with no specified columns — use DEFAULT VALUES syntax
      const db = this.quoteIdentifier(database);
      const tbl = this.quoteIdentifier(table);
      const sql = `INSERT INTO ${db}.${tbl} () VALUES ()`;
      const result = await this.query(sql);
      return {
        affectedRows: result.affectedRows ?? 0,
        insertId: result.insertId ?? undefined
      };
    }

    const types = await getSpecialColumnTypes(this, database, table);
    await assertGeometriesAreRead(this, entries, types);

    const db = this.quoteIdentifier(database);
    const tbl = this.quoteIdentifier(table);
    const cols = entries.map(([col]) => this.quoteIdentifier(col)).join(', ');
    const written = entries.map(([col, v]) => writtenValue(v, types.get(col.toLowerCase())));
    const placeholders = written.map(w => w.sql).join(', ');
    const params = written.flatMap(w => w.params);

    const sql = `INSERT INTO ${db}.${tbl} (${cols}) VALUES (${placeholders})`;
    const result = await this.query(sql, params);

    return {
      affectedRows: result.affectedRows ?? 0,
      insertId: result.insertId ?? undefined
    };
  },

  /**
   * Build an EditabilityContext for a given set of result fields.
   * Called by the query handler after every SELECT to annotate the result.
   *
   * Strategy:
   *  1. Collect unique (database, orgTable) pairs from non-expression fields.
   *  2. Fetch PK columns for each table via getPrimaryKeys().
   *  3. Mark a table as "pkInResult" if ALL its PK columns appear in the result.
   *  4. Mark each field as isEditable if its table has pkInResult = true
   *     and the field itself is not a PK or expression column.
   */
  async buildEditabilityContext(
    this: MySQLAdapter,
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext> {
    // Collect unique tables (skip expression/computed columns)
    const tableKeys = new Set<string>();
    for (const f of fields) {
      const db = f.database || databaseContext || this.config?.database || '';
      if (f.orgTable && db && !f.isExpression) {
        tableKeys.add(`${db}\x00${f.orgTable}`);
      }
    }

    const tables: Record<string, TableEditContext> = {};
    const tableTypes: Record<string, Record<string, string>> = {};
    const tableGenerated: Record<string, Set<string>> = {};
    const tableDefaults: Record<string, Record<string, ColumnDefault>> = {};

    for (const key of tableKeys) {
      const [db, tbl] = key.split('\x00');

      const columnsSql = `
        SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      `;
      const colResult = await this.query<{
        COLUMN_NAME: string;
        COLUMN_TYPE: string;
        COLUMN_KEY: string;
        EXTRA: string | null;
        COLUMN_DEFAULT: string | null;
      }>(columnsSql, [db, tbl]);

      const pkColumns = colResult.rows.filter(r => r.COLUMN_KEY === 'PRI').map(r => r.COLUMN_NAME);

      const typeMap: Record<string, string> = {};
      colResult.rows.forEach(r => {
        typeMap[r.COLUMN_NAME] = r.COLUMN_TYPE;
      });
      tableTypes[tbl] = typeMap;

      // Generated columns (`EXTRA` = "VIRTUAL GENERATED" / "STORED GENERATED")
      // cannot be written — MySQL rejects any INSERT/UPDATE that targets them.
      // Match precisely: `DEFAULT_GENERATED` (an expression *default*, MySQL 8.0.13+)
      // is a normal writable column and must NOT be caught here.
      const generatedColumns = new Set(
        colResult.rows
          .filter(r => /\b(?:virtual|stored)\s+generated\b/i.test(r.EXTRA ?? ''))
          .map(r => r.COLUMN_NAME)
      );
      tableGenerated[tbl] = generatedColumns;

      const defaults: Record<string, ColumnDefault> = {};
      for (const r of colResult.rows) {
        if (generatedColumns.has(r.COLUMN_NAME)) continue;
        // An expression default (MySQL 8.0.13+) shows up as DEFAULT_GENERATED with a NULL-looking default text.
        const isExpression = /\bDEFAULT_GENERATED\b/i.test(r.EXTRA ?? '');
        if (r.COLUMN_DEFAULT === null && !isExpression) continue;
        defaults[r.COLUMN_NAME] = {
          defaultValue: mysqlLiteralColumnDefault(r.COLUMN_DEFAULT, r.EXTRA)
        };
      }
      tableDefaults[tbl] = defaults;

      // Check if every PK column is present in the result set for this table
      const pkInResult =
        pkColumns.length > 0 &&
        pkColumns.every(pk =>
          fields.some(
            f =>
              f.orgTable === tbl &&
              (f.database || databaseContext || this.config?.database || '') === db &&
              f.orgName === pk
          )
        );

      tables[tbl] = { database: db, pkColumns, pkInResult };
    }

    // Annotate each field with editability and enrich type definitions
    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = ctx?.pkColumns.includes(field.orgName) ?? false;
      const isGenerated = tableGenerated[field.orgTable]?.has(field.orgName) ?? false;
      field.isEditable = (ctx?.pkInResult ?? false) && !isGenerated;
      if (isGenerated) field.isGenerated = true;

      const columnDefault = tableDefaults[field.orgTable]?.[field.orgName];
      if (columnDefault) {
        field.hasDefault = true;
        if (columnDefault.defaultValue !== undefined)
          field.defaultValue = columnDefault.defaultValue;
      }

      // Enrich type (e.g. detailed enum or char definition)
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
