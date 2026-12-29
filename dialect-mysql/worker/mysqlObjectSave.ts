// The save shared by triggers, functions and procedures, and the settings an event or a view is saved under. After a refused
// save the server is as it was; after a good one only what the user changed is different. MariaDB replaces an object in one
// step. MySQL cannot, so there the new one is tried under a temporary name before the old one goes.
// Every statement is sent alone: `SET NEW.a = 1; SET NEW.b = 2` as a body would otherwise make a trigger of the first half
// and run the second half as a statement of its own.

import { randomUUID } from 'node:crypto';
import { errorMessage } from '@shared/utils/errors';
import { findMysqlRoutineHeader, quoteMysqlText } from '@ext/dialect-mysql/shared/mysqlIdent';
import { commentForMode } from '@ext/dialect-mysql/shared/mysqlRoutineText';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { formatMysqlDefiner } from '@ext/dialect-mysql/shared/mysqlDump';
import type { ObjectSaveResult } from '@shared/types/query.types';
import { giveGrants, readRoutineGrants } from './mysqlGrants';
import type { MySQLAdapter } from './MySQLAdapter';

const log = rootLog.child('mysql');

type MysqlSavedObjectKind = 'TRIGGER' | 'FUNCTION' | 'PROCEDURE' | 'EVENT';

export interface MysqlObjectSessionSettings {
  sqlMode?: string;
  characterSetClient?: string;
  collationConnection?: string;
  timeZone?: string;
  definer?: string;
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
    value === undefined ? [] : [`SET @@session.${name} = ${quoteMysqlText(value)}`]
  );
}

/** At most 64 characters, as the server allows. Random, so that no object of the user can have the name. */
const tempObjectName = (name: string): string =>
  `${[...name].slice(0, 40).join('')}_drg_${randomUUID().slice(0, 8)}`;

/** An ORDER BY for a lookup by name, where the server may find another one whose name differs in case alone. */
export const exactNameFirst = (column: string): string =>
  `CAST(${column} AS BINARY) = CAST(? AS BINARY) DESC`;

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
      ORDER BY ${exactNameFirst('TRIGGER_NAME')}
      LIMIT 1
    `;
    params = [database, name, name];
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

function showCreateColumn(kind: SaveMysqlObjectParams['kind']): string {
  switch (kind) {
    case 'TRIGGER':
      return 'SQL Original Statement';
    case 'FUNCTION':
      return 'Create Function';
    case 'PROCEDURE':
      return 'Create Procedure';
  }
}

/** Whether the server takes the two for one name. MariaDB keeps each trigger in a file, whose name can tell upper from lower case. */
async function isSameObjectName(
  adapter: MySQLAdapter,
  kind: SaveMysqlObjectParams['kind'],
  name: string,
  other: string
): Promise<boolean> {
  if (name === other) return true;
  if (name.toLowerCase() !== other.toLowerCase()) return false;
  if (kind !== 'TRIGGER' || !adapter.isMariaDB) return true;
  const { rows } = await adapter.query<{ foldsCase: number }>(
    'SELECT @@lower_case_table_names <> 0 AS foldsCase'
  );
  return Number(rows[0]?.foldsCase) === 1;
}

/**
 * The statement that makes the object again, quoted as its own `sql_mode` reads it. Not to be able to read it is a reason not to
 * touch the object.
 */
async function readPriorDdl(
  adapter: MySQLAdapter,
  kind: SaveMysqlObjectParams['kind'],
  database: string,
  name: string,
  { sqlMode }: MysqlObjectSessionSettings
): Promise<string> {
  const show = `SHOW CREATE ${kind} ${adapter.quoteIdentifier(database)}.${adapter.quoteIdentifier(name)}`;
  const rows = await adapter.runOnOwnConnection([...objectSettings({ sqlMode }, show), show]);
  const ddl = rows[0]?.[showCreateColumn(kind)];
  if (typeof ddl === 'string' && ddl) {
    const header = kind === 'TRIGGER' ? null : findMysqlRoutineHeader(ddl, kind);
    return header ? commentForMode(ddl, header.nameEnd, sqlMode) : ddl;
  }
  throw new Error(
    `The ${kind.toLowerCase()} "${name}" was not saved: this account may not read its definition, so it could not be ` +
      'restored if the new one is refused.'
  );
}

/** What a new object runs under: what the user chose, else what the object it replaces has. */
export function effectiveSettings(
  chosen: MysqlObjectSessionSettings | undefined,
  prior: MysqlObjectSessionSettings | null
): MysqlObjectSessionSettings {
  return {
    sqlMode: chosen?.sqlMode ?? prior?.sqlMode,
    characterSetClient: chosen?.characterSetClient || prior?.characterSetClient,
    collationConnection: chosen?.collationConnection || prior?.collationConnection,
    timeZone: chosen?.timeZone || prior?.timeZone,
    definer: chosen?.definer || prior?.definer
  };
}

export type MysqlCreateVerb = 'CREATE' | 'CREATE OR REPLACE';

export interface SaveMysqlObjectParams {
  kind: Exclude<MysqlSavedObjectKind, 'EVENT'>;
  database: string;
  /** The object that is edited. Left out for a new one, whose name must be free. */
  originalName?: string;
  newName: string;
  /** What the user chose, in place of what the old object has. */
  overrideSettings?: MysqlObjectSessionSettings;
  buildSql: (name: string, verb: MysqlCreateVerb, effective: MysqlObjectSessionSettings) => string;
  /** Whether MariaDB can put the new one in the place of the old: a trigger that moves to another table cannot. */
  isReplaceable?: boolean;
  /** Adds to the old definition what `SHOW CREATE` leaves out. */
  completeRestoreSql?: (priorDdl: string) => string;
}

/** Each CREATE runs on a connection of its own: its settings never reach the pool. */
export async function saveMysqlObjectSafely(
  adapter: MySQLAdapter,
  params: SaveMysqlObjectParams
): Promise<ObjectSaveResult> {
  const { kind, database, originalName, newName, overrideSettings, buildSql } = params;
  const word = kind.toLowerCase();
  const drop = (name: string) =>
    adapter.query(
      `DROP ${kind} IF EXISTS ${adapter.quoteIdentifier(database)}.${adapter.quoteIdentifier(name)}`
    );
  const create = (settings: MysqlObjectSessionSettings, sql: string) =>
    adapter.runOnOwnConnection([...objectSettings(settings, sql), sql], database);

  const prior = originalName
    ? await readObjectSessionSettings(adapter, kind, database, originalName)
    : null;
  const effective = effectiveSettings(overrideSettings, prior);
  const createAs = (name: string, verb: MysqlCreateVerb = 'CREATE') =>
    create(effective, buildSql(name, verb, effective));
  if (!originalName || !prior) {
    await createAs(newName);
    return { warnings: [] };
  }

  const isSameName = await isSameObjectName(adapter, kind, originalName, newName);
  if (adapter.isMariaDB && isSameName && (params.isReplaceable ?? true)) {
    await createAs(newName, 'CREATE OR REPLACE');
    return { warnings: [] };
  }

  const grants =
    kind === 'TRIGGER'
      ? { statements: [], warnings: [] }
      : await readRoutineGrants(adapter, kind, database, originalName, newName);

  // The old one stays until the new one is there, so a name that is taken costs nothing.
  if (!isSameName) {
    await createAs(newName);
    const warnings = await giveGrants(adapter, grants);
    try {
      await drop(originalName);
    } catch (err) {
      await bestEffort(drop(newName), `drop the ${word} under its new name`, log);
      throw err;
    }
    return { warnings };
  }

  const priorDdl = await readPriorDdl(adapter, kind, database, originalName, prior);
  const tempName = tempObjectName(newName);
  await createAs(tempName);
  // One that stayed would run beside the real one, so the save ends here if it cannot go.
  await drop(tempName);

  await drop(originalName);
  try {
    await createAs(newName);
  } catch (err) {
    try {
      await create(prior, params.completeRestoreSql?.(priorDdl) ?? priorDdl);
    } catch (restoreErr) {
      throw new Error(
        `Failed to save ${word} "${newName}" (${errorMessage(err)}) and could not restore its prior definition ` +
          `(${errorMessage(restoreErr)}). The ${word} has been dropped and must be recreated manually from: \n\n` +
          [`${priorDdl};`, ...grants.statements.map(sql => `${sql};`), ...grants.warnings].join(
            '\n\n'
          )
      );
    }
    const lost = await giveGrants(adapter, grants);
    if (lost.length > 0) throw new Error([errorMessage(err), ...lost].join('\n\n'));
    throw err;
  }
  return { warnings: await giveGrants(adapter, grants) };
}

export function definerClause(definer?: string): string {
  return definer ? `DEFINER = ${formatMysqlDefiner(definer)} ` : '';
}
