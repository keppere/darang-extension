// What a PostgreSQL mirror does once every object is in place: sequences, which are not part of any table's rows, and a
// note of what the source holds that this mirror does not copy.

import { isFatal, type FinalizeContext, type SqlQuery } from '@host/main/backup';
import { pgLiteral } from './pgSql';
import { errorMessage } from '@shared/utils/errors';
import { syncLooseComments } from './pgLooseComments';
import { reportUnsupported } from './pgUnsupported';

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

const qi = (name: string): string => `"${name.replace(/"/g, '""')}"`;

interface SequenceName {
  schema: string;
  name: string;
}

const keyOf = (schema: string, name: string): string => JSON.stringify([schema, name]);
const sequenceSql = (s: SequenceName): string => `${qi(s.schema)}.${qi(s.name)}`;
const sequenceLabel = (s: SequenceName): string => `${s.schema}.${s.name}`;

interface SequenceOwner {
  sequence: SequenceName;
  /** Quoted, as `OWNED BY` takes it. */
  column: string;
  /** The sequence behind an identity column: the column's own, never tied or released by hand. */
  identity: boolean;
}

/** Which column each sequence belongs to: a serial column, `ALTER SEQUENCE ... OWNED BY`, or an identity column. */
async function sequenceOwners(query: SqlQuery): Promise<Map<string, SequenceOwner>> {
  const res = await query(
    `SELECT sn.nspname AS seq_schema, s.relname AS seq, tn.nspname AS t_schema, t.relname AS tbl, a.attname AS col,
            d.deptype = 'i' AS identity
       FROM pg_depend d
       JOIN pg_class s ON s.oid = d.objid
       JOIN pg_namespace sn ON sn.oid = s.relnamespace
       JOIN pg_class t ON t.oid = d.refobjid
       JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        AND s.relkind = 'S' AND sn.nspname !~ '^pg_' AND sn.nspname <> 'information_schema'`
  );
  return new Map(
    res.rows.map(r => {
      const sequence = { schema: text(r.seq_schema), name: text(r.seq) };
      return [
        keyOf(sequence.schema, sequence.name),
        {
          sequence,
          column: `${qi(text(r.t_schema))}.${qi(text(r.tbl))}.${qi(text(r.col))}`,
          identity: r.identity === true || r.identity === 't'
        }
      ];
    })
  );
}

interface SequenceState {
  sequence: SequenceName;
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
  const sequences = listed.rows.map(r => ({ schema: text(r.schema), name: text(r.name) }));
  const out = new Map<string, SequenceState>();
  for (let i = 0; i < sequences.length; i += 100) {
    const batch = sequences.slice(i, i + 100);
    const res = await query(
      batch
        .map(
          (s, n) =>
            `SELECT ${n}::text AS n, last_value::text AS last, is_called AS called FROM ${sequenceSql(s)}`
        )
        .join(' UNION ALL ')
    );
    for (const r of res.rows) {
      const sequence = batch[Number(r.n)];
      out.set(keyOf(sequence.schema, sequence.name), {
        sequence,
        last: text(r.last),
        called: r.called === true || r.called === 't'
      });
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
  const setOwner = async (sequence: SequenceName, owned: string) => {
    try {
      await ctx.target(`ALTER SEQUENCE ${sequenceSql(sequence)} OWNED BY ${owned}`);
    } catch (err) {
      if (isFatal(err)) throw err;
      problems.push(`${sequenceLabel(sequence)} (ownership): ${errorMessage(err)}`);
    }
  };
  for (const [key, owner] of sourceOwners) {
    if (owner.identity || targetOwners.get(key)?.column === owner.column) continue;
    await setOwner(owner.sequence, owner.column);
  }
  // A sequence the source no longer ties to a column must not stay tied to one here: rebuilding that table would drop it.
  for (const [key, owner] of targetOwners) {
    if (!owner.identity && !sourceOwners.has(key) && source.has(key)) {
      await setOwner(owner.sequence, 'NONE');
    }
  }

  // An identity column's sequence is named by its server when the table is made, so a table that was renamed since has
  // another name for it here: it is the same column's.
  const identityOnTarget = new Map(
    [...targetOwners].filter(([, o]) => o.identity).map(([key, o]) => [o.column, key])
  );
  for (const [key, value] of source) {
    const owner = sourceOwners.get(key);
    // Never by its name alone: here that can be another table's.
    const keyThere = owner?.identity ? identityOnTarget.get(owner.column) : key;
    const there = keyThere === undefined ? undefined : target.get(keyThere);
    if (!there || (there.last === value.last && there.called === value.called)) continue;
    if (!INTEGER.test(value.last)) continue;
    const regclass = pgLiteral(sequenceSql(there.sequence));
    try {
      await ctx.target(`SELECT setval(${regclass}::regclass, ${value.last}, ${value.called})`);
    } catch (err) {
      if (isFatal(err)) throw err;
      problems.push(`${sequenceLabel(value.sequence)}: ${errorMessage(err)}`);
    }
  }
  if (problems.length > 0) {
    ctx.warn(
      `${problems.length} sequence${problems.length === 1 ? '' : 's'} could not be set to the source's value: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; …' : ''}`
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
    } catch (err) {
      if (isFatal(err)) throw err;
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
  await syncLooseComments(ctx);
  await compareMaterializedViews(ctx);
  await reportUnsupported(ctx);
}
