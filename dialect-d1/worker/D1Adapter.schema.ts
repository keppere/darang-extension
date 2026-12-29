// ──────────────────────────────────────────────
// D1Adapter — Schema inspection: databases (listed from the Cloudflare API: one connection reaches every
// database its token can see, and creating, renaming or dropping one is an account-level API operation
// Darang does not offer), tables,
// columns, indexes, foreign keys, check constraints, primary keys.
//
// D1 is SQLite under the hood, so introspection reuses the same sqlite_master/PRAGMA queries and
// DDL-parsing helpers as SQLiteAdapter — only the transport differs (HTTP call vs. native call).
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition
} from '@shared/types/query.types';
import type { D1Adapter } from './D1Adapter';
import {
  parseSQLiteDDLColumns,
  type ParsedColumn
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';
import {
  needsIndexSql,
  readIndexInfo,
  type IndexColumnRow,
  type IndexListRow
} from '@ext/dialect-sqlite/shared/family/sqliteIndexes';
import { parseTableCheckConstraints } from '@ext/dialect-sqlite/shared/family/sqliteTableDdlParser';
import { quoteSqliteIdent } from '@ext/dialect-sqlite/shared/family/sqliteTokens';

const q = quoteSqliteIdent;

export interface D1AdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
  getCheckConstraints(database: string, table: string): Promise<CheckConstraintDefinition[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
}

const NOT_SUPPORTED =
  'is a Cloudflare account-level operation, not supported from within Darang. ' +
  'Use `wrangler d1` or the Cloudflare web console, then connect to the resulting database.';

export const d1AdapterSchemaMixin: D1AdapterSchemaMixin = {
  async getDatabases(this: D1Adapter): Promise<string[]> {
    return this.listDatabaseNames();
  },

  async getCollations(): Promise<string[]> {
    return [];
  },

  async createDatabase(_name: string, _collation?: string): Promise<void> {
    throw new Error(`Creating a D1 database ${NOT_SUPPORTED}`);
  },

  async dropDatabase(_name: string): Promise<void> {
    throw new Error(`Dropping a D1 database ${NOT_SUPPORTED}`);
  },

  async editDatabase(_oldName: string, _newName: string, _collation?: string): Promise<void> {
    throw new Error(`Renaming a D1 database ${NOT_SUPPORTED}`);
  },

  async getTables(this: D1Adapter, database: string, _schema?: string): Promise<TableInfo[]> {
    const [result, listResult] = await Promise.all([
      this.execute(
        database,
        `SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`
      ).then(r => r[0]),
      // `wr` (WITHOUT ROWID) and `strict` flags — D1 is SQLite ≥ 3.37 under the hood.
      this.execute(database, `PRAGMA table_list`)
        .then(r => r[0])
        // An older D1 build without `table_list`: the flags stay false and the table list still loads.
        .catch(() => undefined)
    ]);

    const rows = (result?.results ?? []) as { name: string; type: string; sql?: string | null }[];
    const flags = new Map<string, { wr: boolean; strict: boolean }>();
    for (const t of (listResult?.results ?? []) as Array<{
      schema: string;
      name: string;
      type: string;
      wr: number;
      strict: number;
    }>) {
      if (t.schema === 'main' && t.type === 'table') {
        flags.set(t.name, { wr: t.wr === 1, strict: t.strict === 1 });
      }
    }

    return rows.map(r => {
      const isView = r.type === 'view';
      const f = flags.get(r.name);
      return {
        name: r.name,
        type: isView ? ('view' as const) : ('table' as const),
        schema: undefined,
        rowCount: undefined,
        withoutRowid: isView ? undefined : f?.wr,
        strict: isView ? undefined : f?.strict,
        tableOptions: isView ? undefined : (r.sql ?? undefined)
      };
    });
  },

  async getColumns(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<ColumnInfo[]> {
    let ddlMap: Record<string, ParsedColumn> = {};
    try {
      const [masterResult] = await this.execute(
        database,
        `SELECT sql FROM sqlite_master WHERE type='table' AND name = ?`,
        [table]
      );
      const masterRow = masterResult?.results?.[0] as { sql: string } | undefined;
      if (masterRow?.sql) {
        ddlMap = parseSQLiteDDLColumns(masterRow.sql);
      }
    } catch {
      // Ignore
    }

    const [result] = await this.execute(database, `PRAGMA table_xinfo(${q(table)})`);
    const rows = (result?.results ?? []) as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
      hidden: number;
    }>;

    const haveDdl = Object.keys(ddlMap).length > 0;
    const isCompositePk = rows.filter(x => x.pk > 0).length > 1;
    return rows.map(r => {
      const parsed = ddlMap[r.name] || {};
      const isIntegerPk = !isCompositePk && r.pk === 1 && /integer/i.test(r.type);
      return {
        name: r.name,
        type: r.type,
        nullable: r.notnull === 0,
        defaultValue: parsed.defaultValue ?? r.dflt_value ?? undefined,
        isPrimaryKey: r.pk > 0,
        isAutoIncrement: isIntegerPk && (haveDdl ? !!parsed.isAutoIncrement : true),
        isUnique: r.pk > 0 || !!parsed.isUnique,
        isGenerated: parsed.isGenerated || r.hidden > 0,
        generationExpression: parsed.generationExpression,
        generationType: parsed.generationType,
        collation: parsed.collation
      };
    });
  },

  async getIndexes(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<IndexInfo[]> {
    const [listResult] = await this.execute(database, `PRAGMA index_list(${q(table)})`);
    const indexes = (listResult?.results ?? []) as IndexListRow[];

    const result: IndexInfo[] = [];
    for (const idx of indexes) {
      const [columns] = await this.execute(database, `PRAGMA index_xinfo(${q(idx.name)})`);
      const [stored] = needsIndexSql(idx)
        ? await this.execute(
            database,
            `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`,
            [idx.name]
          )
        : [];
      const createSql = (stored?.results?.[0] as { sql: string | null } | undefined)?.sql;
      result.push(readIndexInfo(idx, (columns?.results ?? []) as IndexColumnRow[], createSql));
    }
    return result;
  },

  async getForeignKeys(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<ForeignKeyInfo[]> {
    const [result] = await this.execute(database, `PRAGMA foreign_key_list(${q(table)})`);
    const rows = (result?.results ?? []) as Array<{
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string | null;
      on_update: string;
      on_delete: string;
    }>;

    const pkCache = new Map<string, string[]>();
    const resolveParentCol = async (parentTable: string, seq: number): Promise<string> => {
      let pks = pkCache.get(parentTable);
      if (!pks) {
        try {
          pks = await this.getPrimaryKeys(database, parentTable);
        } catch {
          pks = [];
        }
        pkCache.set(parentTable, pks);
      }
      return pks[seq] ?? '';
    };

    const sorted = rows.slice().sort((a, b) => a.id - b.id || a.seq - b.seq);
    const out: ForeignKeyInfo[] = [];
    for (const r of sorted) {
      out.push({
        name: `fk_${table}_${r.id}`,
        column: r.from,
        referencedTable: r.table,
        referencedColumn: r.to ?? (await resolveParentCol(r.table, r.seq)),
        onUpdate: r.on_update,
        onDelete: r.on_delete
      });
    }
    return out;
  },

  async getCheckConstraints(
    this: D1Adapter,
    database: string,
    table: string
  ): Promise<CheckConstraintDefinition[]> {
    try {
      const [masterResult] = await this.execute(
        database,
        `SELECT sql FROM sqlite_master WHERE type='table' AND name = ?`,
        [table]
      );
      const masterRow = masterResult?.results?.[0] as { sql: string } | undefined;
      return masterRow?.sql ? parseTableCheckConstraints(masterRow.sql) : [];
    } catch {
      return [];
    }
  },

  async getPrimaryKeys(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<string[]> {
    const [result] = await this.execute(database, `PRAGMA table_info(${q(table)})`);
    const rows = (result?.results ?? []) as Array<{ name: string; pk: number }>;
    return rows
      .filter(r => r.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(r => r.name);
  }
};
