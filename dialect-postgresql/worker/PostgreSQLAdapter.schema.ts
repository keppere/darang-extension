// ──────────────────────────────────────────────
// PostgreSQLAdapter — Schema inspection: databases, tables, columns, indexes, foreign keys,
// check constraints, primary keys, schemas.
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition,
  ExclusionConstraintDefinition
} from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';
import { bestEffort, sleep } from '@shared/utils/async';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('postgresql');

/** How long a rename or a drop waits for Darang's own running queries on the database before it gives up. */
const OWN_QUERIES_TIMEOUT_MS = 5_000;
const OWN_QUERIES_POLL_MS = 50;

/** A database to connect to while `name` is dropped or renamed: PostgreSQL refuses both on the current database. */
function adminDatabaseFor(adapter: PostgreSQLAdapter, name: string): string {
  const candidates = [adapter.config?.database, 'postgres', ...adapter.physicalDatabases];
  const known = candidates.find(db => db && db !== name && adapter.physicalDatabases.has(db));
  return known ?? 'postgres';
}

type ExclusiveAction = 'rename' | 'drop';
type RunOnAdminDb = (sql: string, params?: unknown[]) => Promise<unknown>;

/**
 * Closes Darang's own connections to `name`. `pool.end()` would wait for a checked-out client without a limit, so it is
 * called only once they are all idle; a pool that stays busy is left as it was. Its clients must not be terminated from
 * the server instead: a checked-out client has no error listener, so that would crash the worker.
 */
async function closeOwnPool(
  adapter: PostgreSQLAdapter,
  name: string,
  action: ExclusiveAction
): Promise<void> {
  const pool = adapter.pools.get(name);
  if (!pool) return;
  const deadline = Date.now() + OWN_QUERIES_TIMEOUT_MS;
  while (pool.waitingCount > 0 || pool.totalCount > pool.idleCount) {
    if (!adapter.tabSessions.endIdleIn(pool)) {
      throw new Error(
        `Cannot ${action} "${name}": a query tab has an open transaction in it. Commit it or roll it back first.`
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Cannot ${action} "${name}": Darang is still running a query or a transaction in it. ` +
          `Wait for it to finish or cancel it, then ${action} the database again.`
      );
    }
    await sleep(OWN_QUERIES_POLL_MS);
  }
  adapter.pools.delete(name);
  await bestEffort(pool.end(), `close pool before the ${action}`, log);
}

/**
 * Runs `change` with Darang's own connections to `name` closed. It returns the name the database has afterwards, none
 * if it was dropped. Calls for that database wait until it is over.
 */
async function withExclusiveDatabase(
  adapter: PostgreSQLAdapter,
  name: string,
  action: ExclusiveAction,
  change: (run: RunOnAdminDb) => Promise<string | undefined>
): Promise<void> {
  while (adapter.exclusiveChange) await adapter.exclusiveChange.done;
  if (adapter.activeTransaction) {
    throw new Error(
      `Cannot ${action} "${name}": a transaction is open on this connection. Commit it or roll it back first.`
    );
  }
  const adminDb = adminDatabaseFor(adapter, name);
  if (adminDb === name) {
    throw new Error(
      `Cannot ${action} "${name}": there is no other database to connect to while it is changed.`
    );
  }
  // In the background: a transaction that begins on another database meanwhile must not receive the statement.
  const run: RunOnAdminDb = (sql, params = []) =>
    adapter.query(sql, params, adminDb, undefined, undefined, undefined, undefined, {
      background: true
    });
  const previousDb = adapter.currentDatabase;
  const { promise: done, resolve: finish } = Promise.withResolvers<string | undefined>();
  adapter.exclusiveChange = { database: name, done };
  let currentName: string | undefined = name;
  if (previousDb === name) adapter.currentDatabase = adminDb;
  try {
    await closeOwnPool(adapter, name, action);
    currentName = await change(run);
  } finally {
    // Still on the admin database, unless a query for another one ran meanwhile.
    if (adapter.currentDatabase === adminDb) {
      adapter.currentDatabase = previousDb === name ? (currentName ?? adminDb) : previousDb;
    }
    adapter.exclusiveChange = undefined;
    finish(currentName);
  }
}

/** PostgreSQL's 55006 (object_in_use) says who is in the way but not what to do about it. */
function explainRenameFailure(err: unknown, name: string): unknown {
  if (errorCode(err) !== '55006') return err;
  return Object.assign(
    new Error(
      `Cannot rename "${name}": other sessions are connected to it, and PostgreSQL renames a database only when ` +
        `nobody is using it. Disconnect them, then rename it again.\n${errorMessage(err)}`,
      { cause: err }
    ),
    { code: '55006' }
  );
}

export interface PostgreSQLAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  formatBytes(bytes: number): string;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
  getCheckConstraints(
    database: string,
    table: string,
    schema?: string
  ): Promise<CheckConstraintDefinition[]>;
  getExclusionConstraints(
    database: string,
    table: string,
    schema?: string
  ): Promise<ExclusionConstraintDefinition[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
  getSchemas(database: string, includeSystemSchemas?: boolean): Promise<string[]>;
}

export const postgresqlAdapterSchemaMixin: PostgreSQLAdapterSchemaMixin = {
  async getDatabases(this: PostgreSQLAdapter): Promise<string[]> {
    const result = await this.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datistemplate = false AND datallowconn = true ORDER BY datname'
    );
    return result.rows.map(r => r.datname);
  },

  async getCollations(this: PostgreSQLAdapter): Promise<string[]> {
    const result = await this.query<{ collname: string }>(
      'SELECT collname FROM pg_collation ORDER BY collname'
    );
    return result.rows.map(r => r.collname);
  },

  async createDatabase(this: PostgreSQLAdapter, name: string, collation?: string): Promise<void> {
    const dbName = this.quoteIdentifier(name);
    let sql = `CREATE DATABASE ${dbName}`;
    if (collation) {
      sql += ` COLLATE ${this.quoteIdentifier(collation)}`;
    }
    await this.query(sql);
    this.physicalDatabases.add(name);
  },

  async dropDatabase(this: PostgreSQLAdapter, name: string): Promise<void> {
    await withExclusiveDatabase(this, name, 'drop', async run => {
      await bestEffort(
        run(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
          [name]
        ),
        'terminate other sessions before dropping the database',
        log
      );
      await run(`DROP DATABASE ${this.quoteIdentifier(name)}`);
      this.physicalDatabases.delete(name);
      return undefined;
    });
  },

  async editDatabase(
    this: PostgreSQLAdapter,
    oldName: string,
    newName: string,
    _collation?: string
  ): Promise<void> {
    if (oldName === newName) return;
    const oldDb = this.quoteIdentifier(oldName);
    const newDb = this.quoteIdentifier(newName);
    try {
      await withExclusiveDatabase(this, oldName, 'rename', async run => {
        await run(`ALTER DATABASE ${oldDb} RENAME TO ${newDb}`);
        this.physicalDatabases.delete(oldName);
        this.physicalDatabases.add(newName);
        if (this.config?.database === oldName) this.config = { ...this.config, database: newName };
        return newName;
      });
    } catch (err) {
      throw explainRenameFailure(err, oldName);
    }
  },

  formatBytes(bytes: number): string {
    if (bytes === 0 || isNaN(bytes)) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    const floatVal = bytes / Math.pow(k, i);
    return `${parseFloat(floatVal.toFixed(1))} ${sizes[i]}`;
  },

  async getTables(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<TableInfo[]> {
    // In PostgreSQL, database corresponds to connection catalog, and schemas reside inside it.
    // The query lists tables/views in the public schema of the connected database context.
    // relkind 'p' is a declaratively partitioned parent — it has no storage of its own (hence
    // no size) but must still be listed, or it's invisible while its child partitions
    // (relkind 'r', same as any other table) show up unexplained as flat, unrelated tables.
    const sql = `
      SELECT
        c.relname AS name,
        CASE
          WHEN c.relkind = 'v' THEN 'view'
          WHEN c.relkind = 'm' THEN 'materialized_view'
          ELSE 'table'
        END AS type,
        -- Before the first ANALYZE the estimate is -1, which is no count.
        CASE WHEN c.relkind <> 'v' AND c.reltuples >= 0 THEN c.reltuples::bigint END AS rowcount,
        pg_catalog.obj_description(c.oid, 'pg_class') AS comment,
        CASE WHEN c.relkind IN ('r', 'm') THEN pg_total_relation_size(c.oid) END AS sizebytes,
        c.relkind = 'p' AS is_partitioned,
        (
          SELECT parent.relname
          FROM pg_catalog.pg_inherits inh
          JOIN pg_catalog.pg_class parent ON parent.oid = inh.inhparent
          WHERE inh.inhrelid = c.oid
        ) AS partition_parent
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'v', 'm', 'p')
      ORDER BY c.relname
    `;
    const result = await this.query<{
      name: string;
      type: string;
      rowcount: string | null;
      comment: string | null;
      sizebytes: string | null;
      is_partitioned: boolean;
      partition_parent: string | null;
    }>(sql, [schema], database);

    return result.rows.map(r => ({
      name: r.name,
      type: r.type === 'view' || r.type === 'materialized_view' ? r.type : 'table',
      rowCount: r.rowcount ? Number(r.rowcount) : undefined,
      comment: r.comment || undefined,
      size: r.sizebytes ? this.formatBytes(Number(r.sizebytes)) : undefined,
      isPartitioned: r.is_partitioned || undefined,
      partitionParent: r.partition_parent || undefined
    }));
  },

  async getColumns(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<ColumnInfo[]> {
    // `pg_attribute.attidentity` exists from PG 10, `attgenerated` from PG 12. Referencing a
    // catalog column that doesn't exist is a parse-time error (no CASE can guard it), so probe
    // the server version first and only select what this server has.
    const verRes = await this.query<{ num: string | null }>(
      "SELECT current_setting('server_version_num', true) AS num",
      [],
      database
    );
    const serverNum = parseInt(verRes.rows[0]?.num ?? '0', 10) || 0;
    const identityExpr = serverNum >= 100000 ? 'a.attidentity' : `''::"char"`;
    const generatedExpr = serverNum >= 120000 ? 'a.attgenerated' : `''::"char"`;

    const sql = `
      SELECT
        a.attname AS name,
        format_type(a.atttypid, a.atttypmod) AS type,
        NOT a.attnotnull AS nullable,
        pg_get_expr(ad.adbin, ad.adrelid) AS "defaultValue",
        col_description(a.attrelid, a.attnum) AS comment,
        ${identityExpr} AS attidentity,
        ${generatedExpr} AS attgenerated,
        COALESCE((
          SELECT true FROM pg_constraint con
          WHERE con.conrelid = a.attrelid AND con.contype = 'p' AND a.attnum = ANY(con.conkey)
        ), false) AS "isPrimaryKey",
        COALESCE((
          SELECT i.indisunique FROM pg_index i
          WHERE i.indrelid = a.attrelid AND a.attnum = ANY(string_to_array(array_to_string(i.indkey, ' '), ' ')::int2[]) AND i.indisunique AND NOT i.indisprimary LIMIT 1
        ), false) AS "isUnique",
        (pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL) AS "isAutoIncrement"
      FROM pg_attribute a
      JOIN pg_class c ON a.attrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      LEFT JOIN pg_attrdef ad ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum
    `;
    const result = await this.query<{
      name: string;
      type: string;
      nullable: boolean;
      defaultValue: string | null;
      comment: string | null;
      attidentity: string | null;
      attgenerated: string | null;
      isPrimaryKey: boolean;
      isUnique: boolean;
      isAutoIncrement: boolean;
    }>(sql, [schema, table], database);

    return result.rows.map(r => {
      const isGenerated = r.attgenerated === 's' || r.attgenerated === 'v';
      const identity =
        r.attidentity === 'a' ? 'ALWAYS' : r.attidentity === 'd' ? 'BY DEFAULT' : undefined;
      // A plain SERIAL column's default is `nextval('…_seq'::regclass)` — that's implied by the
      // SERIAL keyword, so drop it (like the generation expression for a generated column) to
      // keep the SQL Code preview and the edit diff clean.
      const isSerialDefault =
        r.isAutoIncrement && !identity && /^nextval\(/i.test(r.defaultValue?.trim() ?? '');
      return {
        name: r.name,
        type: r.type,
        nullable: r.nullable,
        // For a generated column pg_attrdef holds the generation expression, not a default.
        defaultValue: isGenerated || isSerialDefault ? undefined : (r.defaultValue ?? undefined),
        isPrimaryKey: r.isPrimaryKey,
        isAutoIncrement: r.isAutoIncrement,
        identity,
        isGenerated: isGenerated || undefined,
        generationExpression: isGenerated ? (r.defaultValue ?? undefined) : undefined,
        generationType: isGenerated ? (r.attgenerated === 'v' ? 'VIRTUAL' : 'STORED') : undefined,
        comment: r.comment || undefined,
        isUnique: r.isUnique,
        unsigned: false
      };
    });
  },

  async getIndexes(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<IndexInfo[]> {
    // `pg_index.indnkeyatts` (key vs INCLUDE column count) exists from PG 11.
    const verRes = await this.query<{ num: string | null }>(
      "SELECT current_setting('server_version_num', true) AS num",
      [],
      database
    );
    const serverNum = parseInt(verRes.rows[0]?.num ?? '0', 10) || 0;
    const isIncluded = serverNum >= 110000 ? 'k.pos > ix.indnkeyatts' : 'false';

    // One row per index column, the INCLUDE ones after the key. `unnest(indkey::text)` keeps 0 entries (expression columns)
    // that the old INNER JOIN on pg_attribute silently dropped [P4]; `pg_get_expr(indpred, …)`
    // recovers the partial-index WHERE the old query never selected [P5]; `indoption` bit 0 is
    // the per-column DESC flag. `pg_get_indexdef(indexrelid, k, true)` renders the exact
    // expression text for an expression column; a plain column falls back to its catalog name.
    const sql = `
      SELECT
        i.relname AS index_name,
        NOT ix.indisunique AS non_unique,
        am.amname AS index_type,
        k.pos::int AS pos,
        (k.attnum = '0') AS is_expression,
        COALESCE(a.attname, pg_get_indexdef(ix.indexrelid, k.pos::int, true)) AS column_name,
        COALESCE(
          (NULLIF(split_part(ix.indoption::text, ' ', k.pos::int), ''))::int & 1 = 1,
          false
        ) AS descending,
        ${isIncluded} AS is_included,
        pg_get_expr(ix.indpred, ix.indrelid) AS predicate
      FROM pg_class t
      JOIN pg_index ix ON t.oid = ix.indrelid
      JOIN pg_class i ON ix.indexrelid = i.oid
      JOIN pg_am am ON i.relam = am.oid
      JOIN pg_namespace n ON t.relnamespace = n.oid
      CROSS JOIN LATERAL unnest(string_to_array(ix.indkey::text, ' ')) WITH ORDINALITY AS k(attnum, pos)
      LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = NULLIF(k.attnum, '0')::int2
      WHERE n.nspname = $1 AND t.relname = $2
      ORDER BY i.relname, k.pos
    `;
    const result = await this.query<{
      index_name: string;
      non_unique: boolean;
      index_type: string;
      pos: number;
      is_expression: boolean;
      column_name: string;
      descending: boolean;
      is_included: boolean;
      predicate: string | null;
    }>(sql, [schema, table], database);

    const indexMap = new Map<string, IndexInfo>();
    for (const row of result.rows) {
      let entry = indexMap.get(row.index_name);
      if (!entry) {
        entry = {
          name: row.index_name,
          columns: [],
          unique: !row.non_unique,
          type: row.index_type.toUpperCase(),
          expressions: [],
          descending: [],
          predicate: row.predicate ?? undefined
        };
        indexMap.set(row.index_name, entry);
      }
      if (row.is_included) {
        (entry.includeColumns ??= []).push(row.column_name);
        continue;
      }
      entry.columns.push(row.column_name);
      entry.expressions!.push(row.is_expression);
      entry.descending!.push(row.descending);
    }
    // Drop the per-column flag arrays when nothing is set — an all-false `[false, …]` here would
    // read as "changed" against the `undefined` the editor round-trips back (IndexList strips
    // all-false arrays on save).
    return [...indexMap.values()].map(idx => ({
      ...idx,
      expressions: idx.expressions?.some(Boolean) ? idx.expressions : undefined,
      descending: idx.descending?.some(Boolean) ? idx.descending : undefined
    }));
  },

  async getForeignKeys(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<ForeignKeyInfo[]> {
    // From pg_constraint: information_schema pairs every column of a composite key with every other, mixes up two
    // tables whose keys have one name, and leaves out a key that points at a unique index.
    const action = (column: string) =>
      `CASE ${column} WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' ` +
      `WHEN 'd' THEN 'SET DEFAULT' ELSE 'NO ACTION' END`;
    const sql = `
      SELECT
        con.conname AS name,
        a.attname AS "column",
        rn.nspname AS "referencedSchema",
        rc.relname AS "referencedTable",
        ra.attname AS "referencedColumn",
        ${action('con.confupdtype')} AS "onUpdate",
        ${action('con.confdeltype')} AS "onDelete",
        con.confmatchtype = 'f' AS "isMatchFull",
        con.condeferrable AS "isDeferrable",
        con.condeferred AS "isDeferred",
        con.convalidated AS "isValidated",
        -- Through jsonb, since the column is not there before PostgreSQL 15.
        (SELECT string_agg(quote_ident(d.attname), ', ' ORDER BY d.attnum)
           FROM jsonb_array_elements_text(nullif(to_jsonb(con) -> 'confdelsetcols', 'null')) AS col
           JOIN pg_attribute d ON d.attrelid = con.conrelid AND d.attnum = col::int) AS "deleteSets",
        parent.oid IS NOT NULL AS "isInherited"
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_class rc ON rc.oid = con.confrelid
      JOIN pg_namespace rn ON rn.oid = rc.relnamespace
      CROSS JOIN LATERAL generate_subscripts(con.conkey, 1) AS pos
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[pos]
      JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = con.confkey[pos]
      -- Through jsonb, since the column is not there before PostgreSQL 11.
      LEFT JOIN pg_constraint parent ON parent.oid = (to_jsonb(con) ->> 'conparentid')::oid
      WHERE con.contype = 'f'
        AND n.nspname = $1
        AND c.relname = $2
        -- A key to a partitioned table has one more of itself for each partition.
        AND parent.conrelid IS DISTINCT FROM con.conrelid
      ORDER BY con.conname, pos
    `;
    const result = await this.query<{
      name: string;
      column: string;
      referencedSchema: string;
      referencedTable: string;
      referencedColumn: string;
      onUpdate: string;
      onDelete: string;
      isMatchFull: boolean;
      isDeferrable: boolean;
      isDeferred: boolean;
      isValidated: boolean;
      deleteSets: string | null;
      isInherited: boolean;
    }>(sql, [schema, table], database);

    return result.rows.map(r => ({
      name: r.name,
      column: r.column,
      referencedTable: r.referencedTable,
      referencedColumn: r.referencedColumn,
      onUpdate: r.onUpdate,
      onDelete: r.onDelete,
      referencedSchema: r.referencedSchema,
      isMatchFull: r.isMatchFull || undefined,
      isInherited: r.isInherited || undefined,
      attributes:
        [
          r.deleteSets && `(${r.deleteSets})`,
          r.isDeferrable && 'DEFERRABLE',
          r.isDeferred && 'INITIALLY DEFERRED',
          !r.isValidated && 'NOT VALID'
        ]
          .filter(Boolean)
          .join(' ') || undefined
    }));
  },

  async getCheckConstraints(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<CheckConstraintDefinition[]> {
    const sql = `
      SELECT
        tc.constraint_name AS name,
        cc.check_clause AS expression
      FROM information_schema.table_constraints tc
      JOIN information_schema.check_constraints cc
        ON tc.constraint_name = cc.constraint_name
        AND tc.constraint_schema = cc.constraint_schema
      WHERE tc.constraint_type = 'CHECK'
        AND tc.table_schema = $1
        AND tc.table_name = $2
    `;
    const result = await this.query<{ name: string; expression: string }>(
      sql,
      [schema, table],
      database
    );
    return result.rows
      .filter(
        r => !r.name.endsWith('_not_null') && !r.expression.toLowerCase().includes('is not null')
      )
      .map(r => ({
        name: r.name,
        expression: r.expression,
        enforced: true
      }));
  },

  async getExclusionConstraints(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<ExclusionConstraintDefinition[]> {
    const sql = `
      SELECT
        con.conname AS name,
        pg_catalog.pg_get_constraintdef(con.oid) AS definition
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND con.contype = 'x'
    `;
    const result = await this.query<{ name: string; definition: string }>(
      sql,
      [schema, table],
      database
    );
    return result.rows.map(r => ({
      name: r.name,
      // pg_get_constraintdef returns the full "EXCLUDE USING gist (...) [WHERE (...)]" text —
      // strip the leading keyword since it's implicit in the DDL we build around this value.
      definition: r.definition.replace(/^EXCLUDE\s+/i, '')
    }));
  },

  async getPrimaryKeys(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<string[]> {
    const sql = `
      SELECT a.attname AS column_name
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey::int2[])
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary
      ORDER BY array_position(i.indkey::int2[], a.attnum)
    `;
    const result = await this.query<{ column_name: string }>(sql, [schema, table], database);
    return result.rows.map(r => r.column_name);
  },

  async getSchemas(
    this: PostgreSQLAdapter,
    database: string,
    includeSystemSchemas = false
  ): Promise<string[]> {
    // The explorer tree passes includeSystemSchemas=true and hides them client-side behind
    // its per-database "Show System Schemas" toggle (see buildDbTreeRows.ts +
    // SchemaCapabilities.isSystemSchema); every other caller (ERD, export, the object
    // editors' schema pickers) wants user schemas only.
    const filter = includeSystemSchemas
      ? ''
      : `WHERE schema_name NOT LIKE 'pg_%' AND schema_name != 'information_schema'`;
    const sql = `
      SELECT schema_name
      FROM information_schema.schemata
      ${filter}
      ORDER BY schema_name
    `;
    const result = await this.query<{ schema_name: string }>(sql, [], database);
    return result.rows.map(r => r.schema_name);
  }
};
