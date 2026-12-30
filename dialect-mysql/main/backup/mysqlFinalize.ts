// What a MySQL/MariaDB mirror does once every object is in place: the order triggers fire in and the database's comment,
// which no object's definition holds, and a note of what the source has that was not copied.

import { isFatal, type FinalizeContext, type ObjectRef, type SqlQuery } from '@host/main/backup';
import { errorMessage } from '@shared/utils/errors';
import { createOnTarget, readDefinition } from './mysqlObjects';
import { readGrants } from './mysqlServerInfo';
import { unseenKindWarnings } from './privileges';

/** The triggers of each table, timing and event, in the order they fire. */
async function firingOrder(query: SqlQuery, database: string): Promise<Map<string, ObjectRef[]>> {
  const res = await query(
    `SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tbl, ACTION_TIMING AS timing, EVENT_MANIPULATION AS event
       FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?
      ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`,
    [database]
  );
  const groups = new Map<string, ObjectRef[]>();
  for (const r of res.rows) {
    const key = JSON.stringify([r.tbl, r.timing, r.event]);
    const group = groups.get(key) ?? [];
    group.push({ kind: 'trigger', name: String(r.name), table: String(r.tbl) });
    groups.set(key, group);
  }
  return groups;
}

/**
 * Triggers of the same event fire in the order they were created, and `SHOW CREATE TRIGGER` leaves out the `FOLLOWS` or
 * `PRECEDES` one was placed with. A trigger made last fires last, so those after the first difference are made again.
 */
async function levelTriggerOrder(ctx: FinalizeContext): Promise<void> {
  const [source, target] = await Promise.all([
    firingOrder(ctx.source, ctx.database),
    firingOrder(ctx.target, ctx.database)
  ]);
  for (const [key, there] of target) {
    const wanted = (source.get(key) ?? []).filter(s => there.some(t => t.name === s.name));
    if (wanted.length !== there.length) continue;
    const from = wanted.findIndex((trigger, i) => trigger.name !== there[i].name);
    if (from === -1) continue;
    for (const trigger of wanted.slice(from)) {
      try {
        const def = await readDefinition(ctx.source, ctx.database, trigger, 'source', ctx.q);
        if (!def) throw new Error('its definition is hidden from this account');
        await createOnTarget(ctx.target, def, ctx.q);
      } catch (err) {
        if (isFatal(err)) throw err;
        ctx.warn(
          `The triggers of ${trigger.table} fire in another order than on the source: ${trigger.name}: ${errorMessage(err)}`
        );
        break;
      }
    }
  }
}

/** MariaDB 10.5 and later keep a comment on the database; the column is not there on any other server. */
async function databaseComment(query: SqlQuery, database: string): Promise<string | undefined> {
  const res = await query('SELECT * FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [
    database
  ]);
  const comment = res.rows[0]?.SCHEMA_COMMENT;
  return typeof comment === 'string' ? comment : undefined;
}

async function levelDatabaseComment(ctx: FinalizeContext): Promise<void> {
  const [source, target] = await Promise.all([
    databaseComment(ctx.source, ctx.database),
    databaseComment(ctx.target, ctx.database)
  ]);
  if (source === undefined || source === (target ?? '')) return;
  if (target === undefined) {
    ctx.warn(
      'Not mirrored: the comment of the database. The release of the destination keeps none.'
    );
    return;
  }
  try {
    await ctx.target(`ALTER DATABASE ${ctx.q(ctx.database)} COMMENT = ?`, [source]);
  } catch (err) {
    if (isFatal(err)) throw err;
    ctx.warn(`The comment of the database could not be copied: ${errorMessage(err)}`);
  }
}

async function reportNotMirrored(ctx: FinalizeContext): Promise<void> {
  for (const said of unseenKindWarnings(
    await readGrants(ctx.source),
    ctx.database,
    ctx.sourceRefs
  )) {
    ctx.warn(said);
  }
  const versioned = await ctx.source(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'SYSTEM VERSIONED'`,
    [ctx.database]
  );
  const count = Number(versioned.rows[0]?.n) || 0;
  if (count > 0) {
    ctx.warn(
      `Not mirrored: the history of ${count} system-versioned table${count === 1 ? '' : 's'}. The current rows are copied, and the destination keeps a history of its own.`
    );
  }
}

export async function finalizeMysql(ctx: FinalizeContext): Promise<void> {
  await levelTriggerOrder(ctx);
  await levelDatabaseComment(ctx);
  await reportNotMirrored(ctx);
}
