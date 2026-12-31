// What a PostgreSQL database can hold that the mirror does not copy: counted on every run, so nothing is left out unsaid.

import { isFatal, type FinalizeContext } from '@host/main/backup';
import { errorMessage } from '@shared/utils/errors';

const NOT_SYSTEM = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;
const notExt = (catalog: string, alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM pg_depend ed WHERE ed.classid = '${catalog}'::regclass AND ed.objid = ${alias}.oid AND ed.deptype = 'e')`;

/** The oid of the first object that is not the server's own. */
const FIRST_USER_OID = 16384;

/** What is counted, and the `FROM` and `WHERE` that find it. */
const UNSUPPORTED: readonly (readonly [string, string])[] = [
  [
    'aggregates',
    `pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prokind IN ('a', 'w') AND ${NOT_SYSTEM} AND ${notExt('pg_proc', 'p')}`
  ],
  [
    'rules',
    `pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE r.rulename <> '_RETURN' AND ${NOT_SYSTEM} AND ${notExt('pg_class', 'c')}`
  ],
  [
    'foreign tables',
    `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'f' AND ${NOT_SYSTEM}`
  ],
  ['foreign servers', `pg_foreign_server`],
  [
    'operators',
    `pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
      WHERE ${NOT_SYSTEM} AND ${notExt('pg_operator', 'o')}`
  ],
  [
    'operator classes',
    `pg_opclass o JOIN pg_namespace n ON n.oid = o.opcnamespace
      WHERE ${NOT_SYSTEM} AND ${notExt('pg_opclass', 'o')}`
  ],
  [
    'casts',
    `pg_cast k WHERE k.oid >= ${FIRST_USER_OID} AND ${notExt('pg_cast', 'k')}
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_cast'::regclass AND d.objid = k.oid AND d.deptype = 'i')`
  ],
  ['languages', `pg_language l WHERE l.oid >= ${FIRST_USER_OID} AND ${notExt('pg_language', 'l')}`],
  [
    'collations',
    `pg_collation o JOIN pg_namespace n ON n.oid = o.collnamespace
      WHERE ${NOT_SYSTEM} AND ${notExt('pg_collation', 'o')}`
  ],
  [
    'text search configurations and dictionaries',
    `(SELECT cfgnamespace AS ns, 'pg_ts_config'::regclass AS cat, oid FROM pg_ts_config
      UNION ALL SELECT dictnamespace, 'pg_ts_dict'::regclass, oid FROM pg_ts_dict) s
      JOIN pg_namespace n ON n.oid = s.ns
      WHERE ${NOT_SYSTEM} AND NOT EXISTS (
        SELECT 1 FROM pg_depend ed WHERE ed.classid = s.cat AND ed.objid = s.oid AND ed.deptype = 'e')`
  ],
  [
    'statistics objects',
    `pg_statistic_ext e JOIN pg_namespace n ON n.oid = e.stxnamespace WHERE ${NOT_SYSTEM}`
  ],
  [
    'range types',
    `pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typtype = 'r' AND ${NOT_SYSTEM} AND ${notExt('pg_type', 't')}`
  ],
  [
    'base types',
    `pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typtype = 'b' AND ${NOT_SYSTEM} AND ${notExt('pg_type', 't')}
        AND NOT EXISTS (SELECT 1 FROM pg_type e WHERE e.typarray = t.oid)`
  ],
  [
    'tables with INHERITS',
    `pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND ${NOT_SYSTEM}`
  ],
  // Only the n_distinct options are set by people: servers since late 2026 write one of their own (pg_attver) into every column.
  [
    'column storage or statistics settings',
    `pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type t ON t.oid = a.atttypid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'm') AND a.attnum > 0 AND NOT a.attisdropped AND ${NOT_SYSTEM}
        AND ${notExt('pg_class', 'c')}
        AND (a.attstorage <> t.typstorage OR COALESCE(a.attstattarget, -1) >= 0
             OR COALESCE(to_jsonb(a) ->> 'attcompression', '') <> ''
             OR EXISTS (SELECT 1 FROM unnest(a.attoptions) o
                         WHERE split_part(o, '=', 1) IN ('n_distinct', 'n_distinct_inherited')))`
  ],
  [
    'replica identity settings',
    `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND c.relreplident <> 'd' AND ${NOT_SYSTEM}`
  ],
  [
    'invalid indexes',
    `pg_index x JOIN pg_class c ON c.oid = x.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT x.indisvalid AND ${NOT_SYSTEM}`
  ],
  [
    'database settings',
    `pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase, unnest(s.setconfig) v
      WHERE d.datname = current_database()`
  ],
  ['event triggers', `pg_event_trigger g WHERE ${notExt('pg_event_trigger', 'g')}`],
  ['publications', `pg_publication`],
  ['large objects', `pg_largeobject_metadata`]
];

export async function reportUnsupported(ctx: FinalizeContext): Promise<void> {
  let found: string[];
  try {
    const res = await ctx.source(
      UNSUPPORTED.map(
        ([, from], i) => `SELECT ${i}::text AS i, count(*)::int AS n FROM ${from}`
      ).join(' UNION ALL ')
    );
    found = res.rows
      .filter(r => Number(r.n) > 0)
      .sort((a, b) => Number(a.i) - Number(b.i))
      .map(r => `${Number(r.n)} ${UNSUPPORTED[Number(r.i)][0]}`);
  } catch (err) {
    if (isFatal(err)) throw err;
    ctx.warn(
      `It could not be checked whether the source holds something this mirror does not copy: ${errorMessage(err)}`
    );
    return;
  }
  if (found.length > 0) {
    ctx.warn(
      `Not mirrored (the source has ${found.join(', ')}): this mirror copies tables, data and the objects around them, not these.`
    );
  }
}
