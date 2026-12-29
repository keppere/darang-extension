import {
  commonExportStrategy as commonStrategy,
  quoteDouble,
  type ExportDialectStrategy,
  type ExportView
} from '@host/main/dialects';
import { buildCreateTypeDDL, buildDropTypeDDL, getPostgresCustomTypes } from './postgresqlTypes';
import { postgresSequenceDdl } from './postgresqlSequences';
import {
  buildIdentityResetSQL,
  buildNotValidChecksSql,
  buildPostgresTableDdl,
  buildPostgresToMysqlTableDdl,
  getMaterializedViewDDL,
  getMaterializedViewIndexDefs
} from './postgresqlDdl';
import {
  buildPostgresRefreshMaterializedView,
  sortPostgresViewsByDependency
} from './postgresqlExportSql';

const qualified = (schema: string, name: string) => `${quoteDouble(schema)}.${quoteDouble(name)}`;

const dropForeignKeySql: NonNullable<ExportDialectStrategy['dropForeignKeySql']> = (table, fk) =>
  `ALTER TABLE ${qualified(table.schema, table.name)} DROP CONSTRAINT IF EXISTS ${quoteDouble(fk.name)};`;

const PG_TRIGGER = `FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND t.tgname = $2 AND ($3::text IS NULL OR c.relname = $3) AND NOT t.tgisinternal`;
// The trigger of a partitioned table has one more of itself on each partition, which comes with it. Through jsonb, since the
// column is not there before PostgreSQL 13.
const IS_OWN_TRIGGER = `coalesce(to_jsonb(t) ->> 'tgparentid', '0') = '0'`;
const TRIGGER_STATES: Record<string, string> = {
  O: 'ENABLE',
  D: 'DISABLE',
  R: 'ENABLE REPLICA',
  A: 'ENABLE ALWAYS'
};

export const postgresqlStrategy: ExportDialectStrategy = {
  ...commonStrategy,
  stepIsolation: 'savepoint',

  async selectedViewKinds(adapter, database, schemas) {
    const kindMap = new Map<string, ExportView['kind']>();
    for (const s of schemas) {
      try {
        const objs = await adapter.getTables(database, s);
        for (const o of objs) {
          if (o.type === 'view' || o.type === 'materialized_view') {
            kindMap.set(`${s}.${o.name}`, o.type);
          }
        }
      } catch {
        // Ignore: best-effort introspection
      }
    }
    return kindMap;
  },

  async partitionEdges(adapter, database) {
    const res = await adapter.query<{
      child_schema: string;
      child_name: string;
      parent_schema: string;
      parent_name: string;
    }>(
      `
                SELECT
                  cn.nspname AS child_schema,
                  c.relname AS child_name,
                  pn.nspname AS parent_schema,
                  p.relname AS parent_name
                FROM pg_inherits inh
                JOIN pg_class c ON c.oid = inh.inhrelid
                JOIN pg_namespace cn ON cn.oid = c.relnamespace
                JOIN pg_class p ON p.oid = inh.inhparent
                JOIN pg_namespace pn ON pn.oid = p.relnamespace
              `,
      [],
      database
    );
    return res.rows.map(row => ({
      child: { schema: row.child_schema, name: row.child_name },
      parent: { schema: row.parent_schema, name: row.parent_name }
    }));
  },

  async partitionedTables(adapter, database) {
    const res = await adapter.query<{
      parent_schema: string;
      parent_name: string;
      child_schema: string | null;
      child_name: string | null;
    }>(
      `
            SELECT
              pn.nspname AS parent_schema,
              p.relname AS parent_name,
              cn.nspname AS child_schema,
              c.relname AS child_name
            FROM pg_class p
            JOIN pg_namespace pn ON pn.oid = p.relnamespace
            LEFT JOIN pg_inherits inh ON inh.inhparent = p.oid
            LEFT JOIN pg_class c ON c.oid = inh.inhrelid
            LEFT JOIN pg_namespace cn ON cn.oid = c.relnamespace
            WHERE p.relkind = 'p'
          `,
      [],
      database
    );
    return res.rows.map(row => ({
      parent: { schema: row.parent_schema, name: row.parent_name },
      child:
        row.child_schema !== null && row.child_name !== null
          ? { schema: row.child_schema, name: row.child_name }
          : null
    }));
  },

  databaseDdl(database, { drop, create }) {
    const qDb = quoteDouble(database);
    let text = '';
    if (drop) text += `DROP DATABASE IF EXISTS ${qDb};\n`;
    if (create) text += `CREATE DATABASE ${qDb};\n` + `\\c ${qDb}` + '\n\n';
    return text;
  },

  async dropTriggerSql(source, database, trigger) {
    try {
      const trgDef = await source.getTrigger(database, trigger.name, trigger.schema, trigger.table);
      return `DROP TRIGGER IF EXISTS ${quoteDouble(trigger.name)} ON ${qualified(trigger.schema, trgDef.table)} CASCADE;`;
    } catch {
      // Ignore: best-effort introspection
      return undefined;
    }
  },
  dropViewSql: view =>
    `${view.kind === 'materialized_view' ? 'DROP MATERIALIZED VIEW' : 'DROP VIEW'} IF EXISTS ${qualified(view.schema, view.name)} CASCADE;`,
  liveDropViewSql: (view, quote) =>
    `${view.kind === 'materialized_view' ? 'DROP MATERIALIZED VIEW' : 'DROP VIEW'} IF EXISTS ${quote(view.schema)}.${quote(view.name)} CASCADE`,
  dropTableSql: (quote, table) =>
    `DROP TABLE IF EXISTS ${quoteDouble(table.schema)}.${quote(table.name)} CASCADE;`,
  dropForeignKeySql,

  async extensionsSql(adapter, database) {
    const res = await adapter.query(
      `SELECT e.extname AS name, n.nspname AS schema
         FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname <> 'plpgsql' ORDER BY e.extname`,
      [],
      database
    );
    return res.rows.flatMap(row => {
      const name = String(row.name);
      const schema = String(row.schema);
      return [
        ...(schema === 'public' ? [] : [`CREATE SCHEMA IF NOT EXISTS ${quoteDouble(schema)};`]),
        `CREATE EXTENSION IF NOT EXISTS ${quoteDouble(name)} WITH SCHEMA ${quoteDouble(schema)};`
      ];
    });
  },
  async customTypes(adapter, database) {
    return (await getPostgresCustomTypes(adapter, database)).map(type => ({
      schema: type.schema,
      name: type.name,
      createSql: buildCreateTypeDDL(type),
      dropSql: buildDropTypeDDL(type)
    }));
  },
  materializedViewDdl: (adapter, database, view) =>
    getMaterializedViewDDL(adapter, database, view.name, view.schema),
  refreshMaterializedViewSql: view => buildPostgresRefreshMaterializedView(view.schema, view.name),
  materializedViewIndexSql: (adapter, database, view) =>
    getMaterializedViewIndexDefs(adapter, database, view.schema, view.name),
  sequenceDdl: postgresSequenceDdl,
  insertOverride: columns =>
    columns.some(column => column.identity === 'ALWAYS') ? 'OVERRIDING SYSTEM VALUE ' : '',
  deferredForeignKeys: true,
  // Without a superuser there is no other way: a key can only wait for the end of a transaction if it was made to.
  suspendForeignKey: (table, fk) => ({ suspend: dropForeignKeySql(table, fk) }),
  constraintsAfterRowsSql: (source, database, { schema, name }) =>
    buildNotValidChecksSql(source, database, name, schema),
  identityResetSql: (source, database, table) =>
    buildIdentityResetSQL(source, database, table.schema, table.name),
  tableDdl: {
    postgresql: buildPostgresTableDdl,
    mysql: buildPostgresToMysqlTableDdl
  },

  async sortViews(source, database, views) {
    if (views.length <= 1) return views;
    try {
      const sql = `
      SELECT DISTINCT
        n1.nspname AS "referencingSchema",
        c1.relname AS "referencingName",
        n2.nspname AS "referencedSchema",
        c2.relname AS "referencedName"
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid
      JOIN pg_class c1 ON c1.oid = r.ev_class
      JOIN pg_namespace n1 ON n1.oid = c1.relnamespace
      JOIN pg_class c2 ON c2.oid = d.refobjid
      JOIN pg_namespace n2 ON n2.oid = c2.relnamespace
      WHERE d.classid = 'pg_rewrite'::regclass
        AND d.refclassid = 'pg_class'::regclass
        AND c1.oid <> c2.oid
        AND c1.relkind IN ('v', 'm')
        AND c2.relkind IN ('v', 'm');
    `;
      const res = await source.query<{
        referencingSchema: string;
        referencingName: string;
        referencedSchema: string;
        referencedName: string;
      }>(sql, [], database);
      return sortPostgresViewsByDependency(views, res.rows);
    } catch {
      return views;
    }
  },

  liveObjectsUseDdl: true,
  async viewDdl(source, database, view) {
    const { rows } = await source.query<{
      body: string;
      options: string | null;
      comment: string | null;
    }>(
      `SELECT pg_get_viewdef(c.oid, true) AS body, array_to_string(c.reloptions, ', ') AS options,
              obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'v'`,
      [view.schema, view.name],
      database
    );
    if (!rows[0]) throw new Error('The view is not there any more.');
    const { body, options, comment } = rows[0];
    const name = qualified(view.schema, view.name);
    const ddl = `CREATE OR REPLACE VIEW ${name}${options ? ` WITH (${options})` : ''} AS ${body.trim().replace(/;$/, '')};`;
    return comment ? `${ddl}\nCOMMENT ON VIEW ${name} IS '${comment.replace(/'/g, "''")}';` : ddl;
  },
  async triggerDdl(source, database, trigger) {
    const { rows } = await source.query<{ definition: string }>(
      `SELECT pg_get_triggerdef(t.oid) AS definition ${PG_TRIGGER}
          AND ${IS_OWN_TRIGGER} ORDER BY c.relname`,
      [trigger.schema, trigger.name, trigger.table ?? null],
      database
    );
    return rows[0] && `${rows[0].definition};`;
  },
  async triggerStateSql(source, database, trigger) {
    // A change on a partitioned table goes on to its partitions, so theirs come after it, and only where they differ.
    const { rows } = await source.query<{ state: string; schema: string; table: string }>(
      `WITH RECURSIVE own AS (
         (SELECT t.oid, t.tgrelid, t.tgenabled AS state, 'O'::"char" AS expected, 0 AS depth
         ${PG_TRIGGER} AND ${IS_OWN_TRIGGER} ORDER BY c.relname LIMIT 1)
         UNION ALL
         SELECT t.oid, t.tgrelid, t.tgenabled, own.state, own.depth + 1
           FROM own JOIN pg_trigger t ON (to_jsonb(t) ->> 'tgparentid')::oid = own.oid
       )
       SELECT own.state, n.nspname AS schema, c.relname AS table
         FROM own JOIN pg_class c ON c.oid = own.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE own.state <> own.expected
        ORDER BY own.depth, n.nspname, c.relname`,
      [trigger.schema, trigger.name, trigger.table ?? null],
      database
    );
    if (rows.length === 0) return undefined;
    return rows
      .map(
        ({ state, schema, table }) =>
          `ALTER TABLE ${qualified(schema, table)} ${TRIGGER_STATES[state]} TRIGGER ${quoteDouble(trigger.name)};`
      )
      .join('\n');
  }
};
