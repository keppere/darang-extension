// The save shared by triggers, functions, procedures and events, which have no `CREATE OR REPLACE` on every server. The new
// one is made under the settings of the old one, first under a temporary name: a refused CREATE leaves the old one alone.
// Every statement is sent alone: `SET NEW.a = 1; SET NEW.b = 2` as a body would otherwise make a trigger of the first half
// and run the second half as a statement of its own.

import { randomUUID } from 'node:crypto';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { formatMysqlDefiner } from '@ext/dialect-mysql/shared/mysqlDump';
import type { MySQLAdapter } from './MySQLAdapter';

const log = rootLog.child('mysql');

export type MysqlSavedObjectKind = 'TRIGGER' | 'FUNCTION' | 'PROCEDURE' | 'EVENT';

export interface MysqlObjectSessionSettings {
  sqlMode?: string;
  characterSetClient?: string;
  collationConnection?: string;
  timeZone?: string;
  definer?: string;
}

/** For the default `sql_mode`, where a backslash is an escape. */
export function escapeMysqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "''");
}

/** Whether a server that is told `charset` reads the UTF-8 the driver sends as the text it is. */
function readsAsSent(charset: string, sql: string): boolean {
  // eslint-disable-next-line no-control-regex -- the whole of ASCII
  if (/^[\x00-\x7f]*$/.test(sql) || /^utf8mb4(?:_|$)/i.test(charset)) return true;
  return /^utf8(?:mb3)?(?:_|$)/i.test(charset) && !/[\u{10000}-\u{10ffff}]/u.test(sql);
}

/**
 * The SET statements that `sql` has to run behind, as `mysqldump` writes them. `sql_mode` is last, because it can change how the
 * others are read. An old client or connection character set that would garble the text (an accent in a routine made by a latin1
 * client) gives way to the session's own.
 */
export function objectSettings(settings: MysqlObjectSessionSettings, sql: string): string[] {
  const { characterSetClient, collationConnection, timeZone, sqlMode } = settings;
  const isKept =
    readsAsSent(characterSetClient ?? 'utf8mb4', sql) &&
    readsAsSent(collationConnection ?? 'utf8mb4', sql);
  const variables: [string, string | undefined][] = [
    ['character_set_client', isKept ? characterSetClient : undefined],
    ['collation_connection', isKept ? collationConnection : undefined],
    ['time_zone', timeZone],
    ['sql_mode', sqlMode]
  ];
  return variables.flatMap(([name, value]) =>
    value === undefined ? [] : [`SET @@session.${name} = '${escapeMysqlString(value)}'`]
  );
}

/** At most 64 characters, as the server allows. Random, so that no object of the user can have the name. */
const tempObjectName = (name: string): string =>
  `${[...name].slice(0, 40).join('')}_drg_${randomUUID().slice(0, 8)}`;

/** Reads an existing object's stored session settings from information_schema; null if missing. */
export async function readObjectSessionSettings(
  adapter: MySQLAdapter,
  kind: MysqlSavedObjectKind,
  database: string,
  name: string
): Promise<MysqlObjectSessionSettings | null> {
  let sql: string;
  let params: unknown[];
  if (kind === 'TRIGGER') {
    sql = `
      SELECT SQL_MODE AS sqlMode,
             CHARACTER_SET_CLIENT AS characterSetClient,
             COLLATION_CONNECTION AS collationConnection,
             DEFINER AS definer
      FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME = ?
      LIMIT 1
    `;
    params = [database, name];
  } else if (kind === 'EVENT') {
    sql = `
      SELECT SQL_MODE AS sqlMode,
             CHARACTER_SET_CLIENT AS characterSetClient,
             COLLATION_CONNECTION AS collationConnection,
             TIME_ZONE AS timeZone,
             DEFINER AS definer
      FROM information_schema.EVENTS
      WHERE EVENT_SCHEMA = ? AND EVENT_NAME = ?
      LIMIT 1
    `;
    params = [database, name];
  } else {
    sql = `
      SELECT SQL_MODE AS sqlMode,
             CHARACTER_SET_CLIENT AS characterSetClient,
             COLLATION_CONNECTION AS collationConnection,
             DEFINER AS definer
      FROM information_schema.ROUTINES
      WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ? AND ROUTINE_NAME = ?
      LIMIT 1
    `;
    params = [database, kind, name];
  }

  const res = await adapter.query<{
    sqlMode: string | null;
    characterSetClient: string | null;
    collationConnection: string | null;
    timeZone?: string | null;
    definer: string | null;
  }>(sql, params);
  const row = res.rows[0];
  if (!row) return null;
  return {
    sqlMode: row.sqlMode ?? undefined,
    characterSetClient: row.characterSetClient || undefined,
    collationConnection: row.collationConnection || undefined,
    timeZone: row.timeZone || undefined,
    definer: row.definer || undefined
  };
}

function showCreateColumn(kind: MysqlSavedObjectKind): string {
  switch (kind) {
    case 'TRIGGER':
      return 'SQL Original Statement';
    case 'FUNCTION':
      return 'Create Function';
    case 'PROCEDURE':
      return 'Create Procedure';
    case 'EVENT':
      return 'Create Event';
  }
}

/**
 * The statement that makes the object again, quoted as its own `sql_mode` reads it. Not to be able to read it is a reason not to
 * touch the object.
 */
async function readPriorDdl(
  adapter: MySQLAdapter,
  kind: MysqlSavedObjectKind,
  database: string,
  name: string,
  { sqlMode }: MysqlObjectSessionSettings
): Promise<string> {
  const show = `SHOW CREATE ${kind} ${adapter.quoteIdentifier(database)}.${adapter.quoteIdentifier(name)}`;
  const rows = await adapter.runOnOwnConnection([...objectSettings({ sqlMode }, show), show]);
  const ddl = rows[0]?.[showCreateColumn(kind)];
  if (typeof ddl === 'string' && ddl) return ddl;
  throw new Error(
    `The ${kind.toLowerCase()} "${name}" was not saved: this account may not read its definition, so it could not be ` +
      'restored if the new one is refused.'
  );
}

export interface SaveMysqlObjectParams {
  kind: MysqlSavedObjectKind;
  database: string;
  /** The object that the new one takes the place of, if there is one. */
  oldName?: string;
  newName: string;
  /** What the user chose, in place of what the old object has. */
  overrideSettings?: MysqlObjectSessionSettings;
  buildTempSql: (tempName: string, effective: MysqlObjectSessionSettings) => string;
  buildFinalSql: (effective: MysqlObjectSessionSettings) => string;
}

/** Each CREATE runs on a connection of its own: its settings never reach the pool. */
export async function saveMysqlObjectSafely(
  adapter: MySQLAdapter,
  params: SaveMysqlObjectParams
): Promise<void> {
  const { kind, database, oldName, newName, overrideSettings, buildTempSql, buildFinalSql } =
    params;
  const word = kind.toLowerCase();
  const drop = (name: string) =>
    adapter.query(
      `DROP ${kind} IF EXISTS ${adapter.quoteIdentifier(database)}.${adapter.quoteIdentifier(name)}`
    );
  const create = (settings: MysqlObjectSessionSettings, sql: string) =>
    adapter.runOnOwnConnection([...objectSettings(settings, sql), sql], database);

  const prior = oldName ? await readObjectSessionSettings(adapter, kind, database, oldName) : null;
  const effective: MysqlObjectSessionSettings = {
    sqlMode: overrideSettings?.sqlMode ?? prior?.sqlMode,
    characterSetClient: overrideSettings?.characterSetClient || prior?.characterSetClient,
    collationConnection: overrideSettings?.collationConnection || prior?.collationConnection,
    timeZone: overrideSettings?.timeZone || prior?.timeZone,
    definer: overrideSettings?.definer || prior?.definer
  };
  if (!oldName || !prior) {
    await create(effective, buildFinalSql(effective));
    return;
  }

  // The old one stays until the new one is there, so a name that is taken costs nothing.
  if (oldName.toLowerCase() !== newName.toLowerCase()) {
    await create(effective, buildFinalSql(effective));
    try {
      await drop(oldName);
    } catch (err) {
      await bestEffort(drop(newName), `drop the ${word} under its new name`, log);
      throw err;
    }
    return;
  }

  const priorDdl = await readPriorDdl(adapter, kind, database, oldName, prior);
  const tempName = tempObjectName(newName);
  await create(effective, buildTempSql(tempName, effective));
  // One that stayed would run beside the real one, so the save ends here if it cannot go.
  await drop(tempName);

  await drop(oldName);
  try {
    await create(effective, buildFinalSql(effective));
  } catch (err) {
    try {
      await create(prior, priorDdl);
    } catch (restoreErr) {
      throw new Error(
        `Failed to save ${word} "${newName}" (${errorMessage(err)}) and could not restore its prior definition ` +
          `(${errorMessage(restoreErr)}). The ${word} has been dropped and must be recreated manually from: \n\n${priorDdl}`
      );
    }
    throw err;
  }
}

export function definerClause(definer?: string): string {
  return definer ? `DEFINER = ${formatMysqlDefiner(definer)} ` : '';
}
