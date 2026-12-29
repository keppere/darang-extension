// ──────────────────────────────────────────────
// SQLiteAdapter — Schema inspection: databases (mostly unsupported — one file per connection),
// tables, columns, indexes, foreign keys, check constraints, primary keys.
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition
} from '@shared/types/query.types';
import type { SQLiteAdapter } from './SQLiteAdapter';
import { databaseList } from './handles';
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

export interface SQLiteAdapterSchemaMixin {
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

export const sqliteAdapterSchemaMixin: SQLiteAdapterSchemaMixin = {
  async getDatabases(this: SQLiteAdapter): Promise<string[]> {
    // The connection's own file plus the attached databases, also those a typed ATTACH added.
    const schemas = databaseList(this.requireDb());
    const attached = schemas
      .map(({ name }) => name)
      .filter(name => !['main', 'temp'].includes(name));
    return [this.dbName, ...attached];
  },

  async getCollations(): Promise<string[]> {
    return [];
  },

  async createDatabase(_name: string, _collation?: string): Promise<void> {
    throw new Error(
      'SQLite does not support creating databases via SQL. Open a new .db file to create a new database.'
    );
  },

  async dropDatabase(_name: string): Promise<void> {
    throw new Error('SQLite does not support dropping databases via SQL.');
  },

  async editDatabase(_oldName: string, _newName: string, _collation?: string): Promise<void> {
    throw new Error('SQLite does not support renaming databases via SQL.');
  },

  async getTables(this: SQLiteAdapter, database: string, _schema?: string): Promise<TableInfo[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    // Internal `sqlite_*` objects (sqlite_sequence, sqlite_stat1/4, sqlite_schema, …) are hidden
    // unless the connection opted in via `showSystemObjects` — mirrors Postgres's system-schema
    // toggle. Auto-indexes are surfaced by getIndexes, not here.
    const systemFilter = this.showSystemObjects ? '' : `AND name NOT LIKE 'sqlite_%'`;
    const rows = db
      .prepare(
        `SELECT name, type, sql FROM ${this.quoteIdentifier(sch)}.sqlite_master WHERE type IN ('table', 'view') ${systemFilter} ORDER BY name`
      )
      .all() as { name: string; type: string; sql: string | null }[];

    // Row-count *estimates* from the query planner's stats table, populated by `ANALYZE`.
    // Every sqlite_stat1 row for a table (one per index, or one with idx NULL) begins its
    // `stat` string with a row count. For a *partial* index that leading number is the count
    // of rows matching the index predicate, which is ≤ the table total — so take the max
    // across a table's rows rather than the first. The table doesn't exist until ANALYZE has
    // run at least once (hence the try/catch), the numbers go stale, and an empty table
    // records nothing — so this is a hint, not a live `COUNT(*)` (which would scan).
    let statRows: { tbl: string; stat: string | null }[] = [];
    try {
      statRows = db
        .prepare(`SELECT tbl, stat FROM ${this.quoteIdentifier(sch)}.sqlite_stat1`)
        .all() as typeof statRows;
    } catch {
      // sqlite_stat1 absent — ANALYZE has never run. Leave rowCount undefined.
    }

    const rowCounts = new Map<string, number>();
    for (const s of statRows) {
      const n = Number.parseInt((s.stat ?? '').trim().split(/\s+/)[0] ?? '', 10);
      if (Number.isFinite(n) && n >= 0) {
        rowCounts.set(s.tbl, Math.max(rowCounts.get(s.tbl) ?? 0, n));
      }
    }

    // `PRAGMA table_list` (SQLite ≥ 3.37, always true for the bundled better-sqlite3) reports
    // the `wr` (WITHOUT ROWID) / `strict` flags and a `type` that distinguishes `virtual` and
    // `shadow` (FTS/RTree internal) tables — in one shot.
    const tableFlags = new Map<string, { wr: boolean; strict: boolean; type: string }>();
    const shadowTables = new Set<string>();
    try {
      const listRows = db.prepare(`PRAGMA table_list`).all() as Array<{
        schema: string;
        name: string;
        type: string;
        wr: number;
        strict: number;
      }>;
      for (const t of listRows) {
        if (t.schema !== sch) continue;
        if (t.type === 'shadow') shadowTables.add(t.name);
        tableFlags.set(t.name, { wr: t.wr === 1, strict: t.strict === 1, type: t.type });
      }
    } catch {
      // Older SQLite without PRAGMA table_list — leave the flags undefined.
    }

    return rows
      .filter(r => this.showSystemObjects || !shadowTables.has(r.name))
      .map(r => {
        const isView = r.type === 'view';
        const flags = tableFlags.get(r.name);
        const isVirtual = flags?.type === 'virtual';
        const virtualModule = isVirtual
          ? (r.sql?.match(/\bUSING\s+([A-Za-z0-9_]+)/i)?.[1]?.toLowerCase() ?? undefined)
          : undefined;
        return {
          name: r.name,
          type: isView ? ('view' as const) : ('table' as const),
          schema: undefined,
          rowCount: isView ? undefined : rowCounts.get(r.name),
          withoutRowid: isView ? undefined : flags?.wr,
          strict: isView ? undefined : flags?.strict,
          isVirtual: isVirtual || undefined,
          virtualModule,
          tableOptions: isView || isVirtual ? undefined : (r.sql ?? undefined)
        };
      });
  },

  async getColumns(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<ColumnInfo[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);

    let ddlMap: Record<string, ParsedColumn> = {};
    try {
      const masterRow = db
        .prepare(`SELECT sql FROM ${q(sch)}.sqlite_master WHERE type='table' AND name = ?`)
        .get(table) as { sql: string } | undefined;
      if (masterRow?.sql) {
        ddlMap = parseSQLiteDDLColumns(masterRow.sql);
      }
    } catch {
      // Ignore
    }

    const rows = db.prepare(`PRAGMA ${q(sch)}.table_xinfo(${q(table)})`).all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
      hidden: number;
    }>;

    const haveDdl = Object.keys(ddlMap).length > 0;
    // AUTOINCREMENT only ever applies to a single-column INTEGER PRIMARY KEY.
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
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<IndexInfo[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const indexes = db.prepare(`PRAGMA ${q(sch)}.index_list(${q(table)})`).all() as IndexListRow[];
    return indexes.map(idx => {
      const columns = db
        .prepare(`PRAGMA ${q(sch)}.index_xinfo(${q(idx.name)})`)
        .all() as IndexColumnRow[];
      const stored = needsIndexSql(idx)
        ? (db
            .prepare(`SELECT sql FROM ${q(sch)}.sqlite_master WHERE type='index' AND name = ?`)
            .get(idx.name) as { sql: string | null } | undefined)
        : undefined;
      return readIndexInfo(idx, columns, stored?.sql);
    });
  },

  async getForeignKeys(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<ForeignKeyInfo[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const rows = db.prepare(`PRAGMA ${q(sch)}.foreign_key_list(${q(table)})`).all() as Array<{
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string | null;
      on_update: string;
      on_delete: string;
    }>;

    // A bare `REFERENCES parent` omits the column list, so SQLite reports `to = null`, meaning
    // the parent's primary key columns in key order.
    const pkCache = new Map<string, string[]>();
    const resolveParentCol = (parentTable: string, seq: number): string => {
      let pks = pkCache.get(parentTable);
      if (!pks) {
        try {
          const info = db.prepare(`PRAGMA ${q(sch)}.table_info(${q(parentTable)})`).all() as Array<{
            name: string;
            pk: number;
          }>;
          pks = info
            .filter(r => r.pk > 0)
            .sort((a, b) => a.pk - b.pk)
            .map(r => r.name);
        } catch {
          pks = [];
        }
        pkCache.set(parentTable, pks);
      }
      return pks[seq] ?? '';
    };

    // One entry per column, the way the other adapters report them: a composite key shares its
    // name across its rows and consumers group by it.
    return rows
      .slice()
      .sort((a, b) => a.id - b.id || a.seq - b.seq)
      .map(r => ({
        name: `fk_${table}_${r.id}`,
        column: r.from,
        referencedTable: r.table,
        referencedColumn: r.to ?? resolveParentCol(r.table, r.seq),
        onUpdate: r.on_update,
        onDelete: r.on_delete
      }));
  },

  async getCheckConstraints(
    this: SQLiteAdapter,
    database: string,
    table: string
  ): Promise<CheckConstraintDefinition[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);

    try {
      const masterRow = db
        .prepare(`SELECT sql FROM ${q(sch)}.sqlite_master WHERE type='table' AND name = ?`)
        .get(table) as { sql: string } | undefined;
      return masterRow?.sql ? parseTableCheckConstraints(masterRow.sql) : [];
    } catch {
      return [];
    }
  },

  async getPrimaryKeys(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<string[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const rows = db.prepare(`PRAGMA ${q(sch)}.table_info(${q(table)})`).all() as Array<{
      name: string;
      pk: number;
    }>;
    return rows
      .filter(r => r.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(r => r.name);
  }
};
