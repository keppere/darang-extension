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
import {
  parseSQLiteDDLColumns,
  extractCreateTableBody,
  splitSqlLines,
  parseCreateIndex
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';
import type { ParsedColumn } from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';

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
    // The connection's own file plus any ATTACH-ed database aliases (shown as sibling nodes).
    return [this.dbName, ...this.attached];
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
        `SELECT name, type, sql FROM "${sch}".sqlite_master WHERE type IN ('table', 'view') ${systemFilter} ORDER BY name`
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
      statRows = db.prepare(`SELECT tbl, stat FROM "${sch}".sqlite_stat1`).all() as typeof statRows;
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
          virtualModule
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
        .prepare(`SELECT sql FROM "${sch}".sqlite_master WHERE type='table' AND name = ?`)
        .get(table) as { sql: string } | undefined;
      if (masterRow?.sql) {
        ddlMap = parseSQLiteDDLColumns(masterRow.sql);
      }
    } catch {
      // Ignore
    }

    const rows = db.prepare(`PRAGMA "${sch}".table_xinfo("${table}")`).all() as Array<{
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
      // A plain `INTEGER PRIMARY KEY` is a rowid alias, not `AUTOINCREMENT` — the two differ
      // (sequence reuse, `WITHOUT ROWID` compatibility). Only report AUTOINCREMENT when the
      // stored DDL actually declares it; fall back to the loose heuristic if the DDL is
      // unavailable/unparsed.
      const isIntegerPk = !isCompositePk && r.pk === 1 && /integer/i.test(r.type);
      return {
        name: r.name,
        type: r.type || 'TEXT',
        nullable: r.notnull === 0,
        defaultValue: r.dflt_value ?? undefined,
        isPrimaryKey: r.pk > 0,
        isAutoIncrement: isIntegerPk && (haveDdl ? !!parsed.isAutoIncrement : true),
        isUnique: r.pk > 0,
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
    const indexes = db.prepare(`PRAGMA "${sch}".index_list("${table}")`).all() as Array<{
      seq: number;
      name: string;
      unique: number;
      origin: string;
      partial: number;
    }>;

    const result: IndexInfo[] = [];
    for (const idx of indexes) {
      // `index_xinfo` carries the per-column descending flag and marks non-key (auxiliary)
      // columns; `index_info` doesn't. Expression columns come back with `name === null`.
      const cols = db.prepare(`PRAGMA "${sch}".index_xinfo("${idx.name}")`).all() as Array<{
        seqno: number;
        cid: number;
        name: string | null;
        desc: number;
        coll: string;
        key: number;
      }>;
      const keyCols = cols.filter(c => c.key === 1);

      let parsed: { columns: string[]; descending: boolean[]; predicate?: string } | undefined;
      if (idx.origin === 'c' || idx.partial === 1) {
        try {
          const row = db
            .prepare(`SELECT sql FROM "${sch}".sqlite_master WHERE type='index' AND name = ?`)
            .get(idx.name) as { sql: string | null } | undefined;
          if (row?.sql) parsed = parseCreateIndex(row.sql);
        } catch {
          /* fall back to PRAGMA data */
        }
      }

      const columns = keyCols.map((c, i) =>
        c.name === null ? (parsed?.columns[i] ?? `<expr ${i + 1}>`) : c.name
      );
      const descending = keyCols.map((c, i) => c.desc === 1 || (parsed?.descending[i] ?? false));
      const expressions = keyCols.map(c => c.name === null);

      result.push({
        name: idx.name,
        unique: idx.unique === 1,
        columns,
        type: 'BTREE',
        descending: descending.some(Boolean) ? descending : undefined,
        expressions: expressions.some(Boolean) ? expressions : undefined,
        predicate: parsed?.predicate,
        origin: idx.name.startsWith('sqlite_autoindex_')
          ? 'auto'
          : (idx.origin as IndexInfo['origin'])
      });
    }
    return result;
  },

  async getForeignKeys(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<ForeignKeyInfo[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const rows = db.prepare(`PRAGMA "${sch}".foreign_key_list("${table}")`).all() as Array<{
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string;
      on_update: string;
      on_delete: string;
    }>;

    // One entry per column, the way the other adapters report them: a composite key shares its
    // name across its rows and consumers group by it. (Collapsing a key to its first column made
    // a composite foreign key unusable for anything that rebuilds it.)
    return rows
      .slice()
      .sort((a, b) => a.id - b.id || a.seq - b.seq)
      .map(r => ({
        name: `fk_${table}_${r.id}`,
        column: r.from,
        referencedTable: r.table,
        referencedColumn: r.to,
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
    const result: CheckConstraintDefinition[] = [];

    try {
      const masterRow = db
        .prepare(`SELECT sql FROM "${sch}".sqlite_master WHERE type='table' AND name = ?`)
        .get(table) as { sql: string } | undefined;
      if (masterRow?.sql) {
        const body = extractCreateTableBody(masterRow.sql);
        if (body) {
          const lines = splitSqlLines(body);
          for (const line of lines) {
            const trimmed = line.trim();
            const checkMatch = trimmed.match(
              /^(?:CONSTRAINT\s+["`\[]?([a-zA-Z0-9_]+)["`\]]?\s+)?CHECK\s*\(([\s\S]*)\)/i
            );
            if (checkMatch) {
              result.push({
                // An unnamed CHECK stays unnamed — a timestamped auto-name churns on every
                // reload and gets re-emitted as a bogus `CONSTRAINT "chk_…"`.
                name: checkMatch[1] || '',
                expression: checkMatch[2].trim(),
                enforced: true
              });
            }
          }
        }
      }
    } catch {
      // Ignore
    }

    return result;
  },

  async getPrimaryKeys(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<string[]> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const rows = db.prepare(`PRAGMA "${sch}".table_info("${table}")`).all() as Array<{
      name: string;
      pk: number;
    }>;
    return rows
      .filter(r => r.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(r => r.name);
  }
};
