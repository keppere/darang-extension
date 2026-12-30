// Comments on things that are not objects of the mirror's own: the database, its extensions, the sequence behind an
// identity column, and what a partition gets from its parent. They are levelled at the end, once everything exists.

import { isFatal, type FinalizeContext, type SqlQuery } from '@host/main/backup';
import { errorMessage } from '@shared/utils/errors';
import { pgLiteral } from './pgSql';

const USER_NS = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/**
 * `target` is what `COMMENT ON` takes and `what` is what the two sides are matched by. They differ for what a server names by
 * itself, after a table's name at the time: a table that was renamed since has another name for it on the destination.
 */
const LOOSE_COMMENTS = `
  SELECT format('DATABASE %I', datname) AS what, format('DATABASE %I', datname) AS target,
         shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE datname = current_database()
  UNION ALL
  SELECT format('EXTENSION %I', extname), format('EXTENSION %I', extname), obj_description(oid, 'pg_extension') FROM pg_extension
   WHERE extname <> 'plpgsql'
  UNION ALL
  SELECT format('SEQUENCE of %I.%I.%I', tn.nspname, t.relname, a.attname), format('SEQUENCE %I.%I', n.nspname, c.relname),
         obj_description(c.oid, 'pg_class')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i'
     AND d.refclassid = 'pg_class'::regclass
    JOIN pg_class t ON t.oid = d.refobjid JOIN pg_namespace tn ON tn.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
   WHERE c.relkind = 'S' AND ${USER_NS}
  UNION ALL
  SELECT format('INDEX of %I.%I from %I.%I', n.nspname, t.relname, rn.nspname, root.relname),
         format('INDEX %I.%I', n.nspname, c.relname), obj_description(c.oid, 'pg_class')
    FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_class root ON root.oid = pg_partition_root(c.oid) JOIN pg_namespace rn ON rn.oid = root.relnamespace
   WHERE ${USER_NS} AND EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = c.oid)
     AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid AND k.contype IN ('p', 'u'))
  UNION ALL
  SELECT format('CONSTRAINT %I ON %I.%I', k.conname, n.nspname, t.relname),
         format('CONSTRAINT %I ON %I.%I', k.conname, n.nspname, t.relname), obj_description(k.oid, 'pg_constraint')
    FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE t.relispartition AND k.contype IN ('c', 'x', 'f') AND (k.conparentid <> 0 OR NOT k.conislocal) AND ${USER_NS}
  UNION ALL
  SELECT format('TRIGGER %I ON %I.%I', g.tgname, n.nspname, t.relname),
         format('TRIGGER %I ON %I.%I', g.tgname, n.nspname, t.relname), obj_description(g.oid, 'pg_trigger')
    FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE NOT g.tgisinternal AND g.tgparentid <> 0 AND ${USER_NS}`;

interface LooseComment {
  target: string;
  comment: string | null;
}

async function read(query: SqlQuery): Promise<Map<string, LooseComment>> {
  const res = await query(LOOSE_COMMENTS);
  return new Map(
    res.rows.map(r => [
      String(r.what),
      { target: String(r.target), comment: r.comment === null ? null : String(r.comment) }
    ])
  );
}

export async function syncLooseComments(ctx: FinalizeContext): Promise<void> {
  const [source, target] = await Promise.all([read(ctx.source), read(ctx.target)]);
  const problems: string[] = [];
  for (const [what, { comment }] of source) {
    const there = target.get(what);
    // Not there: a table that was left out, or that failed and is reported as such.
    if (!there || there.comment === comment) continue;
    try {
      await ctx.target(
        `COMMENT ON ${there.target} IS ${comment === null ? 'NULL' : pgLiteral(comment)}`
      );
    } catch (err) {
      if (isFatal(err)) throw err;
      problems.push(`${there.target}: ${errorMessage(err)}`);
    }
  }
  if (problems.length > 0) {
    ctx.warn(
      `${problems.length} comment${problems.length === 1 ? '' : 's'} could not be copied: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}`
    );
  }
}
