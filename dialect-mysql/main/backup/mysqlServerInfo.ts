// What a MySQL/MariaDB mirror needs to know about the two servers before it touches either: are they the same kind
// and release series, are they really two servers, and can the source account read everything it is about to mirror.

import { log as rootLog } from '@host/main/log';
import {
  checkStep,
  fitWarnings,
  isFatal,
  isLockTimeout,
  warnStep,
  type BackupPreflight,
  type CheckReport,
  type DatabaseAdapter,
  type ObjectDefinition,
  type ObjectRef,
  type ServerIdentity,
  type SqlQuery
} from '@host/main/backup';
import { bestEffort } from '@shared/utils/async';
import { MYSQL_FIT_RULES } from './mysqlFitRules';
import { listObjects, readDefinition } from './mysqlObjects';
import { mayCreateDatabase, unseenKindWarnings } from './privileges';

const log = rootLog.child('backup');

export type MysqlServerFlavor = 'mysql' | 'mariadb';

/** `8.0.46-0ubuntu0.24.04.4` → mysql 8.0; `10.11.6-MariaDB-log` → mariadb 10.11; `5.5.5-10.11.6-MariaDB` → mariadb 10.11. */
export function parseServerVersion(raw: string): {
  flavor: MysqlServerFlavor;
  series: string;
} {
  const flavor: MysqlServerFlavor = /mariadb/i.test(raw) ? 'mariadb' : 'mysql';
  // MariaDB prefixes its version with a fake `5.5.5-` for old replication clients.
  const text = flavor === 'mariadb' ? raw.replace(/^5\.5\.5-/, '') : raw;
  const match = /^(\d+)\.(\d+)/.exec(text.trim());
  return { flavor, series: match ? `${match[1]}.${match[2]}` : text.trim() };
}

const plainQuery =
  (adapter: DatabaseAdapter): SqlQuery =>
  (sql, params = []) =>
    adapter.query(sql, params);

export async function readServerIdentity(adapter: DatabaseAdapter): Promise<ServerIdentity> {
  const query = plainQuery(adapter);
  const base = (
    await query(
      'SELECT VERSION() AS version, @@max_allowed_packet AS packet, @@hostname AS host, @@port AS port'
    )
  ).rows[0];
  const version = String(base?.version ?? '');
  // MariaDB has no server_uuid.
  const uuid = await query('SELECT @@server_uuid AS uuid')
    .then(r => String(r.rows[0]?.uuid ?? ''))
    .catch(() => '');
  const parsed = parseServerVersion(version);
  return {
    ...parsed,
    version,
    pin: uuid ? `uuid:${uuid}` : `host:${String(base?.host ?? '')}:${String(base?.port ?? '')}`,
    maxAllowedPacket: Number(base?.packet) || 0
  };
}

function seriesOlder(a: string, b: string): boolean {
  const [am, an] = a.split('.').map(Number);
  const [bm, bn] = b.split('.').map(Number);
  return am < bm || (am === bm && an < bn);
}

const majorOf = (series: string): number => Number(series.split('.')[0]);

/**
 * What the user should know when the two servers are different releases, or null when they are the same. A different
 * release is never a reason to refuse: what the destination cannot hold is found by `fitWarnings` and by the CREATE
 * statements themselves, and reported object by object.
 */
export function mirrorVersionNote(source: ServerIdentity, target: ServerIdentity): string | null {
  if (source.series === target.series) return null;
  const sameMajor = majorOf(source.series) === majorOf(target.series);
  if (seriesOlder(target.series, source.series)) {
    return `The destination (${target.version}) is older than the source (${source.version})${sameMajor ? '' : ', a different major version'}. Anything the source uses that the destination does not know yet is reported as failed and left out; the rest is copied.`;
  }
  return `The destination (${target.version}) is newer than the source (${source.version})${sameMajor ? '' : ', a different major version'}. That is the safe direction: it reads everything the source has. Definitions print differently across releases, so the mirror remembers what it applied instead of comparing the two servers' text.`;
}

/** Why two servers cannot be mirrored, or null when they can. The release is not a reason (see `mirrorVersionNote`). */
export function checkMirrorCompatibility(
  source: ServerIdentity,
  target: ServerIdentity
): string | null {
  if (source.pin === target.pin) {
    return 'The source and the destination are the same server. A mirror needs two different servers, because the database has the same name on both.';
  }
  if (source.flavor !== target.flavor) {
    return `The source is ${source.flavor === 'mariadb' ? 'MariaDB' : 'MySQL'} and the destination is ${target.flavor === 'mariadb' ? 'MariaDB' : 'MySQL'}. Only the same kind of server can be mirrored.`;
  }
  return null;
}

async function databaseExists(query: SqlQuery, database: string): Promise<boolean> {
  const r = await query('SELECT 1 AS x FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [
    database
  ]);
  return r.rows.length > 0;
}

/** What the account was granted (with the roles that are active), or null when the server does not say. */
export async function readGrants(query: SqlQuery): Promise<string[] | null> {
  try {
    const res = await query('SHOW GRANTS');
    return res.rows.map(r => Object.values(r)[0]).filter((v): v is string => typeof v === 'string');
  } catch (err) {
    if (isFatal(err)) throw err;
    return null;
  }
}

/** Tables the account lists but cannot select from. A table with no readable rows is not a deleted table. */
export async function findInaccessibleTables(
  query: SqlQuery,
  database: string,
  tables: string[],
  q: (n: string) => string,
  /** Told before each table is read: how many are done so far, of how many ("12 of 310"). */
  onTable?: (done: number, total: number) => void
): Promise<string[]> {
  const blocked: string[] = [];
  let done = 0;
  for (const name of tables) {
    onTable?.(done, tables.length);
    done += 1;
    try {
      await query(`SELECT 1 FROM ${q(database)}.${q(name)} LIMIT 0`);
    } catch (err) {
      // A lock that is not given, or a connection that is gone, says nothing about the account's rights.
      if (isLockTimeout(err)) {
        // Say which table gave up: the run has not reached its table loop yet, so nothing else knows.
        throw Object.assign(err as object, { backupTable: name });
      }
      if (isFatal(err)) throw err;
      blocked.push(name);
    }
  }
  return blocked;
}

/**
 * The size of the database as it is now. MySQL 8 answers from statistics it keeps for a day, so a table filled since
 * reads as empty. The setting that turns this off is the session's own: it is made on a reserved connection, and put back
 * before that connection returns to the pool.
 */
async function readSize(
  source: DatabaseAdapter,
  id: ServerIdentity,
  database: string
): Promise<number> {
  const { snapshotId } = await source.beginReadSnapshot!(database);
  const query: SqlQuery = (sql, params = []) => source.querySnapshot!(snapshotId, sql, params);
  const keepsStatistics = id.flavor === 'mysql' && majorOf(id.series) >= 8;
  try {
    if (keepsStatistics) await query('SET SESSION information_schema_stats_expiry = 0');
    const res = await query(
      `SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS bytes
         FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`,
      [database]
    );
    return Number(res.rows[0]?.bytes ?? 0);
  } finally {
    if (keepsStatistics) {
      await bestEffort(
        query('SET SESSION information_schema_stats_expiry = DEFAULT'),
        'restore the statistics expiry',
        log
      );
    }
    await source.endReadSnapshot!(snapshotId);
  }
}

export async function preflightBackup(
  source: DatabaseAdapter,
  target: DatabaseAdapter,
  database: string,
  report?: CheckReport
): Promise<BackupPreflight> {
  const q = (n: string) => source.quoteIdentifier(n);
  const sq = plainQuery(source);
  const tq = plainQuery(target);
  const [srcId, dstId] = await checkStep(report, 'versions', () =>
    Promise.all([readServerIdentity(source), readServerIdentity(target)])
  );
  const identityError = checkMirrorCompatibility(srcId, dstId);
  let compatibilityError = identityError;
  if (identityError) report?.('versions', 'failed');
  const [sourceExists, targetExists] = await checkStep(report, 'database', () =>
    Promise.all([databaseExists(sq, database), databaseExists(tq, database)])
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
  const sourceTables = sourceObjects.filter(o => o.kind === 'table').map(o => o.name);
  // With no source database there is nothing to read, so the last two steps cannot run.
  const inaccessible = sourceExists
    ? await checkStep(report, 'tables', () =>
        findInaccessibleTables(sq, database, sourceTables, q, (done, total) =>
          report?.('tables', 'running', `${done} of ${total} tables`)
        )
      )
    : [];
  if (!sourceExists) report?.('tables', 'skipped');
  if (inaccessible.length > 0) warnStep(report, 'tables');
  report?.('size', sourceExists ? 'running' : 'skipped');
  const estimatedBytes = sourceExists ? await readSize(source, srcId, database) : 0;
  const sourceKeys = new Set(sourceObjects.map(o => `${o.kind}:${o.name}`));

  const privilegeGaps =
    sourceExists && !compatibilityError
      ? unseenKindWarnings(await readGrants(sq), database, sourceObjects)
      : [];
  if (!compatibilityError && !targetExists) {
    const allowed = mayCreateDatabase(await readGrants(tq), database);
    if (allowed === false) {
      compatibilityError = `The destination account may not create the database "${database}", which does not exist there. Grant it CREATE (with the other rights a mirror needs) on that database, or create the database first.`;
    } else if (allowed === null) {
      privilegeGaps.push(
        `It could not be checked that the destination account may create the database "${database}".`
      );
    }
  }

  // Only when the releases differ: reading every table's definition is not free, and the mirror reads them again anyway.
  let fit: string[] = [];
  if (!compatibilityError && sourceExists && srcId.series !== dstId.series) {
    const defs: ObjectDefinition[] = [];
    for (const ref of sourceObjects.filter(o => o.kind === 'table' || o.kind === 'view')) {
      const def = await bestEffort(
        readDefinition(sq, database, ref, 'source', q),
        'read a definition for the version-fit check',
        log
      );
      if (def) defs.push(def);
    }
    fit = fitWarnings(MYSQL_FIT_RULES, srcId, dstId, defs);
  }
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
    versionNote: compatibilityError ? null : mirrorVersionNote(srcId, dstId),
    fitWarnings: fit,
    sourceDatabaseExists: sourceExists,
    targetDatabaseExists: targetExists,
    sourceTables,
    inaccessibleTables: inaccessible,
    privilegeGaps: compatibilityError ? [] : privilegeGaps,
    targetOnlyCount: targetObjects.filter(o => !sourceKeys.has(`${o.kind}:${o.name}`)).length,
    targetObjectCount: targetObjects.length,
    sourceObjectCount: sourceObjects.length,
    estimatedBytes
  };
}
