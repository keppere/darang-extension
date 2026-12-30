// What a PostgreSQL mirror needs to know about the two servers before it touches either: are they two different servers of
// a supported release, can the destination account switch off foreign keys and triggers for its own writes, is the
// destination database (when it exists) built like the source, and can the source account really read every row.

import type { DatabaseAdapter } from '@host/main/backup';
import type { DatabaseInfo, SqlQuery } from '@host/main/backup';
import type { ObjectRef } from '@host/main/backup';
import { listObjects, readDefinitions } from './pgObjects';
import { fitWarnings, isFatal } from '@host/main/backup';
import { PG_FIT_RULES } from './pgFitRules';
import type { BackupPreflight, ServerIdentity } from '@host/main/backup';
import { checkStep, warnStep, type CheckReport } from '@host/main/backup';
import { refKey } from '@host/main/backup';
import { pgLiteral } from './pgSql';
import { TARGET_SESSION_PG } from './pgSession';
import { errorMessage } from '@shared/utils/errors';

/** The empty `public` schema every new database has: it says nothing about what the database holds. */
export const isDefaultPgObject = (o: ObjectRef): boolean =>
  o.kind === 'schema' && o.name === 'public';

/** The oldest release a mirror is supported on: `tgparentid` / `conparentid` (clone detection) need 13. */
export const MIN_PG_MAJOR = 13;

/** PostgreSQL 10 and later number a release by the first part of `server_version_num` (160004 is 16.4). */
export function majorOf(versionNum: number): number {
  return Math.floor(versionNum / 10000);
}

const plain =
  (adapter: DatabaseAdapter, database?: string): SqlQuery =>
  (sql, params = []) =>
    adapter.query(sql, params, database);

export async function readPgIdentity(adapter: DatabaseAdapter): Promise<ServerIdentity> {
  const query = plain(adapter);
  const base = (
    await query(
      `SELECT current_setting('server_version') AS version, current_setting('server_version_num') AS num`
    )
  ).rows[0];
  const version = String(base?.version ?? '');
  const num = Number(base?.num) || 0;
  // The cluster's own id: the same for every route to it (host name, tunnel, pooler). Not every account may read it.
  let pin = await query(`SELECT system_identifier::text AS id FROM pg_control_system()`)
    .then(r => (r.rows[0]?.id ? `sysid:${String(r.rows[0].id)}` : ''))
    .catch(() => '');
  if (!pin) {
    const addr = await query(
      `SELECT COALESCE(inet_server_addr()::text, 'local') AS addr, inet_server_port()::text AS port`
    )
      .then(r => `host:${String(r.rows[0]?.addr ?? '')}:${String(r.rows[0]?.port ?? '')}`)
      .catch(() => 'host:unknown');
    pin = addr;
  }
  return {
    flavor: 'postgresql',
    version,
    series: String(majorOf(num)),
    pin,
    maxAllowedPacket: 0
  };
}

export function checkPgCompatibility(
  source: ServerIdentity,
  target: ServerIdentity
): string | null {
  if (source.pin === target.pin) {
    return 'The source and the destination are the same server. A mirror needs two different servers, because the database has the same name on both.';
  }
  if (source.flavor !== target.flavor) {
    return 'Only a PostgreSQL server can be mirrored onto a PostgreSQL server.';
  }
  for (const [label, id] of [
    ['source', source],
    ['destination', target]
  ] as const) {
    if (Number(id.series) < MIN_PG_MAJOR) {
      return `The ${label} is PostgreSQL ${id.series}. A backup needs PostgreSQL ${MIN_PG_MAJOR} or newer on both sides.`;
    }
  }
  return null;
}

export function pgVersionNote(source: ServerIdentity, target: ServerIdentity): string | null {
  if (source.series === target.series) return null;
  if (Number(target.series) < Number(source.series)) {
    return `The destination (PostgreSQL ${target.series}) is older than the source (PostgreSQL ${source.series}). Anything the source uses that the destination does not know yet is reported as failed and left out; the rest is copied.`;
  }
  return `The destination (PostgreSQL ${target.series}) is newer than the source (PostgreSQL ${source.series}). That is the safe direction: it reads everything the source has.`;
}

// ── the database itself ─────────────────────────────

/** What `CREATE DATABASE` needs to build a database like this one, from `pg_database` whatever the server's version. */
const DATABASE_PROPERTIES = `SELECT to_jsonb(d)::text AS j, pg_encoding_to_char(d.encoding) AS enc FROM pg_database d`;

interface DatabaseRow {
  enc: string;
  collate: string;
  ctype: string;
  /** `c` libc, `i` ICU, `b` builtin (PostgreSQL 15+); absent before. */
  provider: string;
  icuLocale: string;
}

function parseDatabaseRow(row: Record<string, unknown>): DatabaseRow {
  const j = JSON.parse(String(row.j)) as Record<string, unknown>;
  const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return {
    enc: text(row.enc),
    collate: text(j.datcollate),
    ctype: text(j.datctype),
    provider: text(j.datlocprovider) || 'c',
    // PostgreSQL 15 and 16 call it daticulocale, 17 datlocale.
    icuLocale: text(j.datlocale) || text(j.daticulocale)
  };
}

export async function readPgDatabase(
  query: SqlQuery,
  database: string
): Promise<DatabaseInfo | null> {
  const res = await query(`${DATABASE_PROPERTIES} WHERE d.datname = current_database()`);
  if (res.rows.length === 0) return null;
  void database;
  return { properties: { ...parseDatabaseRow(res.rows[0]) } };
}

function sameLocale(a: DatabaseRow, b: DatabaseRow): boolean {
  return a.enc === b.enc && a.collate === b.collate && a.ctype === b.ctype;
}

export async function ensurePgTargetDatabase(
  target: DatabaseAdapter,
  database: string,
  info: DatabaseInfo,
  q: (n: string) => string
): Promise<void> {
  const wanted = info.properties as unknown as DatabaseRow;
  const existing = await target.query(`${DATABASE_PROPERTIES} WHERE d.datname = $1`, [database]);
  if (existing.rows.length > 0) {
    const row = parseDatabaseRow(existing.rows[0]);
    // The order of a text key, and therefore which rows a key range holds, follows the database's collation: two databases
    // that sort differently would put different rows into the same range.
    if (!sameLocale(wanted, row)) {
      throw new Error(
        `The destination database "${database}" already exists with another encoding or collation ` +
          `(${row.enc}, ${row.collate}) than the source (${wanted.enc}, ${wanted.collate}). ` +
          `A mirror needs both alike: drop the destination database, or create it like the source.`
      );
    }
    return;
  }
  const provider =
    wanted.provider === 'i' && wanted.icuLocale
      ? ` LOCALE_PROVIDER icu ICU_LOCALE ${pgLiteral(wanted.icuLocale)}`
      : '';
  await target.query(
    `CREATE DATABASE ${q(database)} TEMPLATE template0 ENCODING ${pgLiteral(wanted.enc)} ` +
      `LC_COLLATE ${pgLiteral(wanted.collate)} LC_CTYPE ${pgLiteral(wanted.ctype)}${provider}`
  );
}

// ── what the source account may read ────────────────

/**
 * Tables whose rows this account cannot be shown in full. The catalog lists every table, readable or not, so a table the
 * account cannot read looks like any other; and a row level security policy can hide rows without any error. Either would
 * read as "the rows are gone" and the mirror would delete them from the destination.
 */
export async function findPgInaccessibleTables(
  query: SqlQuery,
  tables: ObjectRef[]
): Promise<string[]> {
  if (tables.length === 0) return [];
  const res = await query(
    `SELECT n.nspname AS schema, c.relname AS name,
            NOT has_table_privilege(c.oid, 'SELECT') AS no_select,
            (c.relrowsecurity AND NOT r.rolbypassrls AND NOT r.rolsuper
              AND (c.relforcerowsecurity OR NOT pg_has_role(current_user, c.relowner, 'USAGE'))) AS rls
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN pg_roles r
      WHERE c.relkind IN ('r', 'p') AND r.rolname = current_user`
  );
  const wanted = new Set(tables.map(refKey));
  const blocked: string[] = [];
  for (const row of res.rows) {
    const flag = (v: unknown) => v === true || v === 't' || v === 'true';
    const key = refKey({ kind: 'table', schema: String(row.schema), name: String(row.name) });
    if (!wanted.has(key)) continue;
    if (flag(row.no_select)) blocked.push(`${String(row.schema)}.${String(row.name)}`);
    else if (flag(row.rls)) {
      blocked.push(
        `${String(row.schema)}.${String(row.name)} (row level security may hide rows from this account)`
      );
    }
  }
  return blocked;
}

// ── can the destination be written the way a mirror needs ──

/** Whether the account may `SET session_replication_role`, as far as the catalog can tell (null: cannot tell). */
export async function canSetReplicationRole(query: SqlQuery): Promise<boolean | null> {
  const role = (
    await query(
      `SELECT r.rolsuper AS su, current_setting('server_version_num')::int AS num
         FROM pg_roles r WHERE r.rolname = current_user`
    )
  ).rows[0];
  const flag = (v: unknown) => v === true || v === 't' || v === 'true';
  if (flag(role?.su)) return true;
  if (Number(role?.num) >= 150000) {
    const granted = await query(
      `SELECT has_parameter_privilege(current_user, 'session_replication_role', 'SET') AS ok`
    )
      .then(r => flag(r.rows[0]?.ok))
      .catch(() => false);
    if (granted) return true;
  }
  // Hosted PostgreSQL gives its administrators the right through a role of their own.
  for (const hosted of ['rds_superuser', 'cloudsqlsuperuser', 'azure_pg_admin']) {
    const member = await query(
      `SELECT pg_has_role(current_user, ${pgLiteral(hosted)}, 'MEMBER') AS ok`
    )
      .then(r => flag(r.rows[0]?.ok))
      .catch(() => false);
    if (member) return true;
  }
  return null;
}

/** Whether the account may `CREATE DATABASE` (null: the catalog did not say). */
export async function canCreateDatabase(query: SqlQuery): Promise<boolean | null> {
  const role = await query(
    `SELECT (r.rolsuper OR r.rolcreatedb) AS ok FROM pg_roles r WHERE r.rolname = current_user`
  )
    .then(r => r.rows[0])
    .catch(err => {
      if (isFatal(err)) throw err;
      return undefined;
    });
  if (role?.ok === undefined || role.ok === null) return null;
  return role.ok === true || role.ok === 't' || role.ok === 'true';
}

// ── the preflight ───────────────────────────────────

export async function preflightPg(
  source: DatabaseAdapter,
  target: DatabaseAdapter,
  database: string,
  report?: CheckReport
): Promise<BackupPreflight> {
  const [srcId, dstId] = await checkStep(report, 'versions', () =>
    Promise.all([readPgIdentity(source), readPgIdentity(target)])
  );
  // Whether the two servers can be mirrored at all is known from their identities: say so at once.
  const identityError = checkPgCompatibility(srcId, dstId);
  let compatibilityError = identityError;
  if (identityError) report?.('versions', 'failed');
  const sq = plain(source, database);
  const tq = plain(target, database);
  const exists = (adapter: DatabaseAdapter) =>
    adapter
      .query(`SELECT 1 AS x FROM pg_database WHERE datname = $1`, [database])
      .then(r => r.rows.length > 0);
  const [sourceExists, targetExists] = await checkStep(report, 'database', () =>
    Promise.all([exists(source), exists(target)])
  );
  if (!sourceExists) report?.('database', 'failed');

  const [sourceObjects, targetObjects] = await checkStep(
    report,
    'objects',
    async (): Promise<[ObjectRef[], ObjectRef[]]> => [
      sourceExists ? await listObjects(sq, database) : [],
      targetExists ? await listObjects(tq, database) : []
    ]
  );
  const sourceTables = sourceObjects.filter(o => o.kind === 'table');
  // One catalog query for every table, so there is no count to show; with no source database it cannot run.
  const inaccessible = sourceExists
    ? await checkStep(report, 'tables', () => findPgInaccessibleTables(sq, sourceTables))
    : [];
  if (!sourceExists) report?.('tables', 'skipped');
  if (inaccessible.length > 0) warnStep(report, 'tables');
  report?.('size', sourceExists ? 'running' : 'skipped');
  const size = sourceExists
    ? await sq(
        `SELECT COALESCE(sum(pg_total_relation_size(c.oid)), 0)::text AS bytes
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'm') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`
      )
    : { rows: [] };
  const sourceKeys = new Set(sourceObjects.map(refKey));
  // A database made with CREATE DATABASE already has its empty `public` schema. That is not "something that will be
  // removed", and it must not make an empty destination ask for the database name to be typed.
  const targetCounted = targetObjects.filter(o => !isDefaultPgObject(o));

  const privilegeGaps: string[] = [];

  if (!compatibilityError && !targetExists) {
    const allowed = await canCreateDatabase(plain(target));
    if (allowed === false) {
      compatibilityError = `The destination account may not create the database "${database}", which does not exist there. Give it the right (ALTER ROLE <the account> CREATEDB), or create the database first.`;
    } else if (allowed === null) {
      privilegeGaps.push(
        `It could not be checked that the destination account may create the database "${database}".`
      );
    }
  }
  if (!compatibilityError) {
    const able = await canSetReplicationRole(plain(target));
    if (able === null) {
      // Cannot tell from the catalog: try it for real when there is a database to open a session on.
      if (targetExists) {
        try {
          const { sessionId } = await target.beginWriteSession!(database, TARGET_SESSION_PG);
          await target.endWriteSession!(sessionId);
        } catch (err) {
          compatibilityError = errorMessage(err);
        }
      } else {
        privilegeGaps.push(
          'It could not be checked that the destination account may set session_replication_role, which the mirror needs.'
        );
      }
    } else if (!able) {
      compatibilityError =
        'The destination account is not allowed to set session_replication_role, which a mirror needs so that its own writes do not fire foreign keys or triggers. Use a superuser (or rds_superuser) for the destination, or on PostgreSQL 15+ run: GRANT SET ON PARAMETER session_replication_role TO <the account>.';
    }
  }
  if (!compatibilityError && sourceExists && targetExists) {
    const [a, b] = await Promise.all([readPgDatabase(sq, database), readPgDatabase(tq, database)]);
    if (
      a &&
      b &&
      !sameLocale(a.properties as unknown as DatabaseRow, b.properties as unknown as DatabaseRow)
    ) {
      compatibilityError = `The destination database "${database}" has another encoding or collation than the source. A mirror needs both alike: drop the destination database, or create it like the source.`;
    }
  }

  let fit: string[] = [];
  if (!compatibilityError && sourceExists && srcId.series !== dstId.series) {
    const defs = await readDefinitions(
      sq,
      sourceObjects.filter(o => o.kind === 'table' || o.kind === 'view' || o.kind === 'matview'),
      () => {}
    ).catch(() => new Map());
    fit = fitWarnings(PG_FIT_RULES, srcId, dstId, defs.values());
  }
  // What the account may do on the destination (the replication role, the locale) is the "privileges" half of the last step.
  if (sourceExists) {
    const blocked = compatibilityError && !identityError;
    report?.(
      'size',
      blocked ? 'failed' : privilegeGaps.length > 0 || fit.length > 0 ? 'warning' : 'done'
    );
  }

  return {
    source: srcId,
    target: dstId,
    compatibilityError,
    // What a run would do says nothing about a pair that will not run.
    versionNote: compatibilityError ? null : pgVersionNote(srcId, dstId),
    fitWarnings: fit,
    sourceDatabaseExists: sourceExists,
    targetDatabaseExists: targetExists,
    sourceTables: sourceTables.map(t => `${t.schema}.${t.name}`),
    inaccessibleTables: inaccessible,
    privilegeGaps: compatibilityError ? [] : privilegeGaps,
    targetOnlyCount: targetCounted.filter(o => !sourceKeys.has(refKey(o))).length,
    targetObjectCount: targetCounted.length,
    sourceObjectCount: sourceObjects.length,
    estimatedBytes: Number(size.rows[0]?.bytes ?? 0)
  };
}
