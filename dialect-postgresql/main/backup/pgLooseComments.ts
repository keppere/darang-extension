// Comments on things that are not objects of the mirror's own: the database, its extensions, the sequence behind an
// identity column, and what a partition gets from its parent. They are levelled at the end, once everything exists.

import type { FinalizeContext, SqlQuery } from '@host/main/backup';
import { errorMessage } from '@shared/utils/errors';
import { pgLiteral } from './pgSql';

const USER_NS = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/** `target` is what `COMMENT ON` takes; the same text on both sides, so it is also what the two are matched by. */
const LOOSE_COMMENTS = `
  SELECT format('DATABASE %I', datname) AS target, shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE datname = current_database()
  UNION ALL
  SELECT format('EXTENSION %I', extname), obj_description(oid, 'pg_extension') FROM pg_extension
   WHERE extname <> 'plpgsql'
  UNION ALL
  SELECT format('SEQUENCE %I.%I', n.nspname, c.relname), obj_description(c.oid, 'pg_class')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind = 'S' AND ${USER_NS} AND EXISTS (
         SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i')
  UNION ALL
  SELECT format('INDEX %I.%I', n.nspname, c.relname), obj_description(c.oid, 'pg_class')
    FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE ${USER_NS} AND EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = c.oid)
     AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid AND k.contype IN ('p', 'u'))
  UNION ALL
  SELECT format('CONSTRAINT %I ON %I.%I', k.conname, n.nspname, t.relname), obj_description(k.oid, 'pg_constraint')
    FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE t.relispartition AND k.contype IN ('c', 'x', 'f') AND (k.conparentid <> 0 OR NOT k.conislocal) AND ${USER_NS}
  UNION ALL
  SELECT format('TRIGGER %I ON %I.%I', g.tgname, n.nspname, t.relname), obj_description(g.oid, 'pg_trigger')
    FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE NOT g.tgisinternal AND g.tgparentid <> 0 AND ${USER_NS}`;

async function read(query: SqlQuery): Promise<Map<string, string | null>> {
  const res = await query(LOOSE_COMMENTS);
  return new Map(
    res.rows.map(r => [String(r.target), r.comment === null ? null : String(r.comment)])
  );
}

export async function syncLooseComments(ctx: FinalizeContext): Promise<void> {
  const [source, target] = await Promise.all([read(ctx.source), read(ctx.target)]);
  const problems: string[] = [];
  for (const [what, comment] of source) {
    // Not there: a table that was left out, or that failed and is reported as such.
    if (!target.has(what) || target.get(what) === comment) continue;
    try {
      await ctx.target(`COMMENT ON ${what} IS ${comment === null ? 'NULL' : pgLiteral(comment)}`);
    } catch (err) {
      problems.push(`${what}: ${errorMessage(err)}`);
    }
  }
  if (problems.length > 0) {
    ctx.warn(
      `${problems.length} comment${problems.length === 1 ? '' : 's'} could not be copied: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}`
    );
  }
}
