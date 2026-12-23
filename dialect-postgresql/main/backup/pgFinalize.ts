// What a PostgreSQL mirror does once every object is in place: sequences, which are not part of any table's rows, and a
// note of what the source holds that this mirror does not copy.

import type { FinalizeContext, SqlQuery } from '@host/main/backup';
import { pgLiteral } from './pgSql';
import { errorMessage } from '@shared/utils/errors';

const NOT_SYSTEM = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;
const notExt = (catalog: string, alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM pg_depend ed WHERE ed.classid = '${catalog}'::regclass AND ed.objid = ${alias}.oid AND ed.deptype = 'e')`;

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

const qi = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Which column owns each serial/standalone sequence (`ALTER SEQUENCE ... OWNED BY`), keyed by `schema.sequence`. */
async function sequenceOwners(
  query: SqlQuery
): Promise<Map<string, { table: string; column: string }>> {
  const res = await query(
    `SELECT sn.nspname AS seq_schema, s.relname AS seq, tn.nspname AS t_schema, t.relname AS tbl, a.attname AS col
       FROM pg_depend d
       JOIN pg_class s ON s.oid = d.objid
       JOIN pg_namespace sn ON sn.oid = s.relnamespace
       JOIN pg_class t ON t.oid = d.refobjid
       JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'a'
        AND s.relkind = 'S' AND sn.nspname !~ '^pg_' AND sn.nspname <> 'information_schema'`
  );
  return new Map(
    res.rows.map(r => [
      `${text(r.seq_schema)}.${text(r.seq)}`,
      { table: `${qi(text(r.t_schema))}.${qi(text(r.tbl))}`, column: qi(text(r.col)) }
    ])
  );
}

interface SequenceState {
  last: string;
  called: boolean;
}

/**
 * Every sequence's `last_value` and `is_called`, read from the sequences themselves. `pg_sequences.last_value` is NULL
 * for a sequence that was never used and also for one set with `setval(n, false)` or `RESTART WITH n`, so the view cannot tell
 * "next value is 500" from "never used".
 */
async function sequenceStates(query: SqlQuery): Promise<Map<string, SequenceState>> {
  const listed = await query(
    `SELECT schemaname AS schema, sequencename AS name FROM pg_sequences
      WHERE schemaname !~ '^pg_' AND schemaname <> 'information_schema' ORDER BY 1, 2`
  );
  const names = listed.rows.map(r => [text(r.schema), text(r.name)] as const);
  const out = new Map<string, SequenceState>();
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100);
    const res = await query(
      batch
        .map(
          ([schema, name]) =>
            `SELECT ${pgLiteral(`${schema}.${name}`)} AS key, last_value::text AS last, is_called AS called FROM ${qi(schema)}.${qi(name)}`
        )
        .join(' UNION ALL ')
    );
    for (const r of res.rows) {
      out.set(text(r.key), { last: text(r.last), called: r.called === true || r.called === 't' });
    }
  }
  return out;
}

const INTEGER = /^-?\d+$/;

async function syncSequences(ctx: FinalizeContext): Promise<void> {
  const problems: string[] = [];

  const [sourceOwners, targetOwners] = await Promise.all([
    sequenceOwners(ctx.source),
    sequenceOwners(ctx.target)
  ]);
  const [source, target] = await Promise.all([
    sequenceStates(ctx.source),
    sequenceStates(ctx.target)
  ]);
  const alter = async (key: string, owned: string, label: string) => {
    const [schema, ...name] = key.split('.');
    try {
      await ctx.target(`ALTER SEQUENCE ${qi(schema)}.${qi(name.join('.'))} OWNED BY ${owned}`);
    } catch (err) {
      problems.push(`${key} (${label}): ${errorMessage(err)}`);
    }
  };
  for (const [key, owner] of sourceOwners) {
    const have = targetOwners.get(key);
    if (have && have.table === owner.table && have.column === owner.column) continue;
    await alter(key, `${owner.table}.${owner.column}`, 'ownership');
  }
  // A sequence the source no longer ties to a column must not stay tied to one here: rebuilding that table would drop it.
  for (const key of targetOwners.keys()) {
    if (!sourceOwners.has(key) && source.has(key)) await alter(key, 'NONE', 'ownership');
  }

  for (const [key, value] of source) {
    const there = target.get(key);
    if (!there || (there.last === value.last && there.called === value.called)) continue;
    const [schema, ...rest] = key.split('.');
    if (!INTEGER.test(value.last)) continue;
    const regclass = pgLiteral(`${qi(schema)}.${qi(rest.join('.'))}`);
    try {
      await ctx.target(`SELECT setval(${regclass}::regclass, ${value.last}, ${value.called})`);
    } catch (err) {
      problems.push(`${key}: ${errorMessage(err)}`);
    }
  }
  if (problems.length > 0) {
    ctx.warn(
      `${problems.length} sequence${problems.length === 1 ? '' : 's'} could not be set to the source's value: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}`
    );
  }
}

/** Things a database can hold that this mirror does not copy. */
async function reportUnsupported(ctx: FinalizeContext): Promise<void> {
  let rows: { what: string; n: number }[];
  try {
    const res = await ctx.source(
      `SELECT 'aggregates' AS what, count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prokind IN ('a', 'w') AND ${NOT_SYSTEM} AND ${notExt('pg_proc', 'p')}
       UNION ALL SELECT 'rules', count(*)::int FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND ${NOT_SYSTEM}
       UNION ALL SELECT 'foreign tables', count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'f' AND ${NOT_SYSTEM}
       UNION ALL SELECT 'operators', count(*)::int FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
        WHERE ${NOT_SYSTEM} AND ${notExt('pg_operator', 'o')}
       UNION ALL SELECT 'collations', count(*)::int FROM pg_collation o JOIN pg_namespace n ON n.oid = o.collnamespace
        WHERE ${NOT_SYSTEM} AND ${notExt('pg_collation', 'o')}
       UNION ALL SELECT 'statistics objects', count(*)::int FROM pg_statistic_ext e JOIN pg_namespace n ON n.oid = e.stxnamespace
        WHERE ${NOT_SYSTEM}
       UNION ALL SELECT 'range types', count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE t.typtype IN ('r', 'm') AND ${NOT_SYSTEM} AND ${notExt('pg_type', 't')}
       UNION ALL SELECT 'tables with INHERITS', count(*)::int FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT c.relispartition AND ${NOT_SYSTEM}
       UNION ALL SELECT 'event triggers', count(*)::int FROM pg_event_trigger
       UNION ALL SELECT 'publications', count(*)::int FROM pg_publication
       UNION ALL SELECT 'large objects', count(*)::int FROM pg_largeobject_metadata`
    );
    rows = res.rows.map(r => ({ what: text(r.what), n: Number(r.n) || 0 }));
  } catch {
    // A catalog this account cannot read: nothing to report.
    return;
  }
  const found = rows.filter(r => r.n > 0).map(r => `${r.n} ${r.what}`);
  if (found.length > 0) {
    ctx.warn(
      `Not mirrored (the source has ${found.join(', ')}): this mirror copies tables, data and the objects around them, not these.`
    );
  }
}

/**
 * A materialized view cannot be filled by INSERT, so it is created from the destination's own tables, not copied. If the
 * source's was refreshed before its tables last changed, the rows differ for a good reason. Say so, never hide it.
 */
async function compareMaterializedViews(ctx: FinalizeContext): Promise<void> {
  const views = ctx.sourceRefs.filter(r => r.kind === 'matview');
  const hash = (ref: { schema?: string; name: string }) =>
    `SELECT count(*)::text AS n, COALESCE(sum(('x' || substr(m, 1, 16))::bit(64)::bigint::numeric), 0)::text AS x ` +
    `FROM (SELECT md5(t::text) AS m FROM ${qi(ref.schema ?? '')}.${qi(ref.name)} t OFFSET 0) d`;
  const differing: string[] = [];
  for (const view of views) {
    try {
      const [a, b] = [await ctx.source(hash(view)), await ctx.target(hash(view))];
      if (text(a.rows[0]?.n) !== text(b.rows[0]?.n) || text(a.rows[0]?.x) !== text(b.rows[0]?.x)) {
        differing.push(`${view.schema}.${view.name}`);
      }
    } catch {
      // Unpopulated on one side, or not readable: nothing to compare.
    }
  }
  if (differing.length > 0) {
    ctx.warn(
      `${differing.slice(0, 5).join(', ')}${differing.length > 5 ? ', …' : ''}: ` +
        `${differing.length === 1 ? 'this materialized view holds' : 'these materialized views hold'} other rows than on the source. ` +
        `A materialized view cannot be copied: it is built from the destination's own tables when it is first mirrored and is not refreshed by later runs. Refresh it on the source and on the destination to level them.`
    );
  }
}

export async function finalizePg(ctx: FinalizeContext): Promise<void> {
  await syncSequences(ctx);
  await compareMaterializedViews(ctx);
  await reportUnsupported(ctx);
}
