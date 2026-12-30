// What a PostgreSQL database holds, as the mirror sees it: a list of objects (`listObjects`), each one's definition as the
// statements that create it on the destination (`readDefinitions`), and how one is dropped or created there.
//
// PostgreSQL has no SHOW CREATE. The server's own deparsers do the work (`pg_get_viewdef`, `pg_get_functiondef`,
// `pg_get_triggerdef`, `pg_get_indexdef`, `pg_get_constraintdef`, `pg_get_expr`, `format_type`, `pg_get_partkeydef`), and
// both mirror sessions run with an empty `search_path`, so the text they print is schema-qualified and replays anywhere.
// A table is assembled from `pg_attribute` (there is no pg_get_tabledef).
//
// What is a separate object, and why: a table is its columns, defaults, identity, generated columns and its primary/unique
// keys (the key is what ranges are cut on). Indexes, CHECK/EXCLUDE constraints, foreign keys, triggers, policies and
// comments are objects of their own, created once the data is in. So an index added on the source never reloads a large
// table, a foreign key never needs the referenced table to exist yet, and nothing slows the load.

import type { DefMap, SqlQuery } from '@host/main/backup';
import type { MirrorColumn } from '@host/main/backup';
import {
  refKey,
  tableIdOf,
  type ObjectDefinition,
  type ObjectKind,
  type ObjectRef
} from '@host/main/backup';
import { pgIdent as qi, pgLiteral } from './pgSql';

const flag = (v: unknown): boolean => v === true || v === 't' || v === 'true';
const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const nullable = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Schemas the mirror never touches: the system's, and the information schema. */
const USER_NS = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/** Not a member of an extension: those arrive with `CREATE EXTENSION`. */
const notExt = (catalog: string, alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM pg_depend ed WHERE ed.classid = '${catalog}'::regclass AND ed.objid = ${alias}.oid AND ed.deptype = 'e')`;

/** The table (`schema.name`) a child object belongs to: its bare name. */
export function tableNameOf(ref: ObjectRef): string {
  const id = ref.table ?? '';
  return ref.schema && id.startsWith(`${ref.schema}.`) ? id.slice(ref.schema.length + 1) : id;
}

const qualified = (schema: string | undefined, name: string): string =>
  schema ? `${qi(schema)}.${qi(name)}` : qi(name);

const tableOf = (ref: ObjectRef): string => qualified(ref.schema, tableNameOf(ref));

// ── listing ─────────────────────────────────────────

const RELATIONS = `
  SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
         (WITH RECURSIVE a(oid) AS (
            SELECT c.oid UNION ALL SELECT i.inhparent FROM pg_inherits i JOIN a ON i.inhrelid = a.oid
          ) SELECT count(*) - 1 FROM a)::int AS depth
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S') AND ${USER_NS} AND ${notExt('pg_class', 'c')}
     AND NOT (c.relkind = 'S' AND EXISTS (
           SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i'))
   ORDER BY depth, 1, 2`;

export async function listObjects(query: SqlQuery, _database?: string): Promise<ObjectRef[]> {
  const [schemas, exts, types, rels, indexes, constraints, procs, triggers, policies, comments] =
    await Promise.all([
      query(
        `SELECT n.nspname AS name FROM pg_namespace n
          WHERE ${USER_NS} AND ${notExt('pg_namespace', 'n')} ORDER BY 1`
      ),
      query(`SELECT extname AS name FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1`),
      query(
        `SELECT n.nspname AS schema, t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE ${USER_NS} AND ${notExt('pg_type', 't')}
            AND (t.typtype IN ('e', 'd')
                 OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))
          ORDER BY 1, 2`
      ),
      query(RELATIONS),
      query(
        `SELECT n.nspname AS schema, i.relname AS name, t.relname AS tbl
           FROM pg_index x
           JOIN pg_class i ON i.oid = x.indexrelid
           JOIN pg_class t ON t.oid = x.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE ${USER_NS} AND t.relkind IN ('r', 'p', 'm') AND ${notExt('pg_class', 't')} AND x.indisvalid
            AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = x.indexrelid AND d.deptype = 'i')
            AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = x.indexrelid)
          ORDER BY 1, 3, 2`
      ),
      query(
        `SELECT n.nspname AS schema, t.relname AS tbl, c.conname AS name, c.contype AS kind
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE c.contype IN ('c', 'x', 'f') AND c.conislocal AND c.conparentid = 0
            AND ${USER_NS} AND t.relkind IN ('r', 'p') AND ${notExt('pg_class', 't')}
          ORDER BY 1, 2, 3`
      ),
      query(
        `SELECT n.nspname AS schema, p.proname AS name, p.prokind AS kind,
                pg_get_function_identity_arguments(p.oid) AS args
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE p.prokind IN ('f', 'p') AND ${USER_NS} AND ${notExt('pg_proc', 'p')}
            AND p.prolang NOT IN (SELECT oid FROM pg_language WHERE lanname = 'internal')
          ORDER BY 1, 2, 4`
      ),
      query(
        `SELECT n.nspname AS schema, t.relname AS tbl, g.tgname AS name
           FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE NOT g.tgisinternal AND g.tgparentid = 0 AND ${USER_NS}
            AND t.relkind IN ('r', 'p', 'v') AND ${notExt('pg_class', 't')}
          ORDER BY 1, 2, 3`
      ),
      query(
        `SELECT n.nspname AS schema, t.relname AS tbl, p.polname AS name
           FROM pg_policy p JOIN pg_class t ON t.oid = p.polrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE ${USER_NS} AND ${notExt('pg_class', 't')} ORDER BY 1, 2, 3`
      ),
      query(
        `SELECT n.nspname AS schema, c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND ${USER_NS} AND ${notExt('pg_class', 'c')}
            AND (EXISTS (SELECT 1 FROM pg_description d WHERE d.classoid = 'pg_class'::regclass AND d.objoid = c.oid)
                 OR EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype IN ('p', 'u')
                      AND (obj_description(k.oid, 'pg_constraint') IS NOT NULL
                           OR obj_description(k.conindid, 'pg_class') IS NOT NULL)))
          ORDER BY 1, 2`
      )
    ]);

  const refs: ObjectRef[] = [];
  const child = (kind: ObjectKind, r: Record<string, unknown>): ObjectRef => ({
    kind,
    schema: text(r.schema),
    name: text(r.name),
    table: tableIdOf({ schema: text(r.schema), name: text(r.tbl) })
  });
  for (const r of schemas.rows) refs.push({ kind: 'schema', name: text(r.name) });
  for (const r of exts.rows) refs.push({ kind: 'extension', name: text(r.name) });
  for (const r of types.rows)
    refs.push({ kind: 'type', schema: text(r.schema), name: text(r.name) });
  for (const r of rels.rows) {
    const kind: ObjectKind =
      r.kind === 'v' ? 'view' : r.kind === 'm' ? 'matview' : r.kind === 'S' ? 'sequence' : 'table';
    refs.push({ kind, schema: text(r.schema), name: text(r.name) });
  }
  for (const r of indexes.rows) refs.push(child('index', r));
  for (const r of constraints.rows)
    refs.push(child(r.kind === 'f' ? 'foreign_key' : 'constraint', r));
  for (const r of procs.rows) {
    refs.push({
      kind: r.kind === 'p' ? 'procedure' : 'function',
      schema: text(r.schema),
      name: text(r.name),
      args: text(r.args)
    });
  }
  for (const r of triggers.rows) refs.push(child('trigger', r));
  for (const r of policies.rows) refs.push(child('policy', r));
  for (const r of comments.rows) {
    refs.push({
      kind: 'comment',
      schema: text(r.schema),
      name: text(r.name),
      table: tableIdOf({ schema: text(r.schema), name: text(r.name) })
    });
  }
  return refs;
}

// ── definitions ─────────────────────────────────────

function define(
  ref: ObjectRef,
  statements: string[],
  extra: { signature?: string; meta?: Record<string, unknown> } = {}
): ObjectDefinition {
  const ddl = statements.join(';\n');
  return { ref, ddl, statements, signature: extra.signature ?? ddl, meta: extra.meta };
}

/** `COMMENT ON <what> IS '...'`, or `IS NULL` when there is none. */
const commentOn = (what: string, comment: string | null): string =>
  `COMMENT ON ${what} IS ${comment === null ? 'NULL' : pgLiteral(comment)}`;

interface Note {
  /** What the comment is on, as `COMMENT ON` takes it. */
  on: string;
  comment: string | null;
}

const noteStatements = (notes: Note[]): string[] => notes.map(n => commentOn(n.on, n.comment));

/** The comments of a type that is changed in place: the wanted ones, and NULL for those the source does not have. */
function levelNotes(def: ObjectDefinition, existing: ObjectDefinition): string[] {
  const wanted = (def.meta?.notes as Note[]) ?? [];
  const have = (existing.meta?.notes as Note[]) ?? [];
  const gone = have.filter(h => !wanted.some(w => w.on === h.on));
  return [...noteStatements(wanted), ...gone.map(g => commentOn(g.on, null))];
}

/** `{a=1,b=2}` (a reloptions array printed as text) → `WITH (a=1, b=2)`. */
function withOptions(raw: unknown): string {
  const body = text(raw).replace(/^\{|\}$/g, '');
  return body ? ` WITH (${body.split(',').join(', ')})` : '';
}

type Reader = (query: SqlQuery) => Promise<DefMap>;

const rel = (alias: string, kinds: string): string =>
  `${alias}.relkind IN (${kinds}) AND ${USER_NS} AND ${notExt('pg_class', alias)}`;

const readSchemas: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment FROM pg_namespace n
      WHERE ${USER_NS} AND ${notExt('pg_namespace', 'n')}`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = { kind: 'schema', name: text(r.name) };
    out.set(
      refKey(ref),
      define(ref, [
        `CREATE SCHEMA IF NOT EXISTS ${qi(ref.name)}`,
        commentOn(`SCHEMA ${qi(ref.name)}`, nullable(r.comment))
      ])
    );
  }
  return out;
};

const readExtensions: Reader = async query => {
  const res = await query(
    `SELECT e.extname AS name, n.nspname AS schema FROM pg_extension e
       JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname <> 'plpgsql'`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = { kind: 'extension', name: text(r.name) };
    out.set(
      refKey(ref),
      define(
        ref,
        [
          `CREATE EXTENSION IF NOT EXISTS ${qi(ref.name)} WITH SCHEMA ${qi(text(r.schema))} CASCADE`
        ],
        // The version is the destination's own business: only the name and the schema have to agree.
        { signature: `${ref.name}@${text(r.schema)}`, meta: { schema: text(r.schema) } }
      )
    );
  }
  return out;
};

const readTypes: Reader = async query => {
  const [types, labels, attrs, domains, checks] = await Promise.all([
    query(
      `SELECT t.oid::text AS oid, n.nspname AS schema, t.typname AS name, t.typtype AS kind,
              obj_description(t.oid, 'pg_type') AS comment
         FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE ${USER_NS} AND ${notExt('pg_type', 't')}
          AND (t.typtype IN ('e', 'd')
               OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))`
    ),
    query(
      `SELECT e.enumtypid::text AS oid, e.enumlabel AS label FROM pg_enum e ORDER BY e.enumtypid, e.enumsortorder`
    ),
    query(
      `SELECT t.oid::text AS oid, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS typ,
              col_description(c.oid, a.attnum) AS comment
         FROM pg_type t
         JOIN pg_class c ON c.oid = t.typrelid AND c.relkind = 'c'
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY t.oid, a.attnum`
    ),
    query(
      `SELECT t.oid::text AS oid, format_type(t.typbasetype, t.typtypmod) AS base, t.typnotnull AS notnull,
              pg_get_expr(t.typdefaultbin, 0) AS def,
              CASE WHEN t.typcollation <> b.typcollation THEN co.collname END AS coll,
              CASE WHEN t.typcollation <> b.typcollation THEN cn.nspname END AS coll_schema,
              (SELECT string_agg(' CONSTRAINT ' || quote_ident(c.conname) || ' ' || pg_get_constraintdef(c.oid, true), '' ORDER BY c.conname)
                 FROM pg_constraint c WHERE c.contypid = t.oid AND c.contype <> 'n') AS checks
         FROM pg_type t
         JOIN pg_type b ON b.oid = t.typbasetype
         LEFT JOIN pg_collation co ON co.oid = t.typcollation AND t.typcollation <> b.typcollation
         LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
        WHERE t.typtype = 'd'`
    ),
    query(
      `SELECT c.contypid::text AS oid, c.conname AS name, obj_description(c.oid, 'pg_constraint') AS comment
         FROM pg_constraint c
        WHERE c.contypid <> 0 AND obj_description(c.oid, 'pg_constraint') IS NOT NULL ORDER BY c.contypid, c.conname`
    )
  ]);
  const labelsOf = new Map<string, string[]>();
  for (const r of labels.rows) {
    const list = labelsOf.get(text(r.oid)) ?? [];
    list.push(text(r.label));
    labelsOf.set(text(r.oid), list);
  }
  const attrsOf = new Map<string, string[]>();
  /** The comments on a type's parts, by type: the part, and its text. */
  const partNotesOf = new Map<string, { part: string; comment: string }[]>();
  const addPartNote = (r: Record<string, unknown>) => {
    if (nullable(r.comment) === null) return;
    const list = partNotesOf.get(text(r.oid)) ?? [];
    list.push({ part: qi(text(r.name)), comment: text(r.comment) });
    partNotesOf.set(text(r.oid), list);
  };
  checks.rows.forEach(addPartNote);
  for (const r of attrs.rows) {
    addPartNote(r);
    const list = attrsOf.get(text(r.oid)) ?? [];
    list.push(`${qi(text(r.name))} ${text(r.typ)}`);
    attrsOf.set(text(r.oid), list);
  }
  const domainOf = new Map(domains.rows.map(r => [text(r.oid), r]));

  const out: DefMap = new Map();
  for (const r of types.rows) {
    const ref: ObjectRef = { kind: 'type', schema: text(r.schema), name: text(r.name) };
    const name = qualified(ref.schema, ref.name);
    const oid = text(r.oid);
    const comment = nullable(r.comment);
    if (r.kind === 'e') {
      const list = labelsOf.get(oid) ?? [];
      out.set(
        refKey(ref),
        define(
          ref,
          [
            `CREATE TYPE ${name} AS ENUM (${list.map(pgLiteral).join(', ')})`,
            commentOn(`TYPE ${name}`, comment)
          ],
          { meta: { type: 'enum', labels: list, comment } }
        )
      );
    } else if (r.kind === 'd') {
      const d = domainOf.get(oid);
      const clauses = [
        d?.coll ? ` COLLATE ${qi(text(d.coll_schema))}.${qi(text(d.coll))}` : '',
        d?.def !== null && d?.def !== undefined ? ` DEFAULT ${text(d.def)}` : '',
        flag(d?.notnull) ? ' NOT NULL' : '',
        text(d?.checks)
      ].join('');
      const body = `CREATE DOMAIN ${name} AS ${text(d?.base)}${clauses}`;
      // The comment is always written (NULL when there is none), so a comment removed on the source is removed here too.
      const notes = [
        { on: `DOMAIN ${name}`, comment },
        ...(partNotesOf.get(oid) ?? []).map(p => ({
          on: `CONSTRAINT ${p.part} ON DOMAIN ${name}`,
          comment: p.comment
        }))
      ];
      out.set(
        refKey(ref),
        define(ref, [body, ...noteStatements(notes)], { meta: { type: 'domain', body, notes } })
      );
    } else {
      const attributes = attrsOf.get(oid) ?? [];
      const notes = [
        { on: `TYPE ${name}`, comment },
        ...(partNotesOf.get(oid) ?? []).map(p => ({
          on: `COLUMN ${name}.${p.part}`,
          comment: p.comment
        }))
      ];
      out.set(
        refKey(ref),
        define(
          ref,
          [`CREATE TYPE ${name} AS (${attributes.join(', ')})`, ...noteStatements(notes)],
          { meta: { type: 'composite', attributes, notes } }
        )
      );
    }
  }
  return out;
};

const readSequences: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS schema, c.relname AS name, format_type(s.seqtypid, NULL) AS typ,
            s.seqstart::text AS start, s.seqincrement::text AS inc, s.seqmin::text AS min, s.seqmax::text AS max,
            s.seqcache::text AS cache, s.seqcycle AS cycle, obj_description(c.oid, 'pg_class') AS comment
       FROM pg_sequence s
       JOIN pg_class c ON c.oid = s.seqrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${rel('c', `'S'`)}
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i')`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = { kind: 'sequence', schema: text(r.schema), name: text(r.name) };
    const name = qualified(ref.schema, ref.name);
    const options =
      `AS ${text(r.typ)} INCREMENT BY ${text(r.inc)} MINVALUE ${text(r.min)} MAXVALUE ${text(r.max)} ` +
      `START WITH ${text(r.start)} CACHE ${text(r.cache)} ${flag(r.cycle) ? '' : 'NO '}CYCLE`;
    const comment = commentOn(`SEQUENCE ${name}`, nullable(r.comment));
    out.set(
      refKey(ref),
      define(ref, [`CREATE SEQUENCE ${name} ${options}`, comment], {
        meta: { alter: `ALTER SEQUENCE ${name} ${options}`, comment }
      })
    );
  }
  return out;
};

const identityOptions = (r: Record<string, unknown>): string =>
  `START WITH ${text(r.seqstart)} INCREMENT BY ${text(r.seqincrement)} MINVALUE ${text(r.seqmin)} ` +
  `MAXVALUE ${text(r.seqmax)} CACHE ${text(r.seqcache)} ${flag(r.seqcycle) ? '' : 'NO '}CYCLE`;

const readTables: Reader = async query => {
  const [tables, columns, keys] = await Promise.all([
    query(
      `SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name, c.relkind AS kind,
              c.relpersistence AS persistence, c.relispartition AS ispart, c.relrowsecurity AS rls,
              c.relforcerowsecurity AS forcerls, c.reloptions::text AS reloptions,
              pg_get_partkeydef(c.oid) AS partkey, pg_get_expr(c.relpartbound, c.oid) AS partbound,
              (SELECT pn.nspname FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent
                 JOIN pg_namespace pn ON pn.oid = pc.relnamespace WHERE i.inhrelid = c.oid LIMIT 1) AS parent_schema,
              (SELECT pc.relname FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent
                WHERE i.inhrelid = c.oid LIMIT 1) AS parent_name
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${rel('c', `'r', 'p'`)}`
    ),
    query(
      `SELECT a.attrelid::text AS oid, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS typ,
              a.attnotnull AS notnull, a.attidentity AS identity, a.attgenerated AS generated,
              pg_get_expr(d.adbin, d.adrelid) AS def, co.collname AS coll, cn.nspname AS coll_schema,
              sq.seqstart, sq.seqincrement, sq.seqmin, sq.seqmax, sq.seqcache, sq.seqcycle
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type t ON t.oid = a.atttypid
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> t.typcollation
         LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
         LEFT JOIN LATERAL (
              SELECT s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, s.seqcycle
                FROM pg_depend dp JOIN pg_sequence s ON s.seqrelid = dp.objid
               WHERE dp.classid = 'pg_class'::regclass AND dp.refclassid = 'pg_class'::regclass
                 AND dp.refobjid = a.attrelid AND dp.refobjsubid = a.attnum AND dp.deptype = 'i' LIMIT 1
            ) sq ON a.attidentity <> ''
        WHERE ${rel('c', `'r', 'p'`)} AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attrelid, a.attnum`
    ),
    query(
      `SELECT t.oid::text AS oid, c.conname AS name, pg_get_constraintdef(c.oid, true) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE c.contype IN ('p', 'u') AND c.conparentid = 0 AND ${rel('t', `'r', 'p'`)}
        ORDER BY t.oid, (c.contype = 'p') DESC, c.conname`
    )
  ]);
  const columnsOf = new Map<string, Record<string, unknown>[]>();
  for (const r of columns.rows) {
    const list = columnsOf.get(text(r.oid)) ?? [];
    list.push(r);
    columnsOf.set(text(r.oid), list);
  }
  const keysOf = new Map<string, Record<string, unknown>[]>();
  for (const r of keys.rows) {
    const list = keysOf.get(text(r.oid)) ?? [];
    list.push(r);
    keysOf.set(text(r.oid), list);
  }

  const out: DefMap = new Map();
  for (const t of tables.rows) {
    const ref: ObjectRef = { kind: 'table', schema: text(t.schema), name: text(t.name) };
    const name = qualified(ref.schema, ref.name);
    const oid = text(t.oid);
    const head = `CREATE ${text(t.persistence) === 'u' ? 'UNLOGGED ' : ''}TABLE ${name}`;
    const partKey = nullable(t.partkey) ? ` PARTITION BY ${text(t.partkey)}` : '';
    const options = withOptions(t.reloptions);
    let create: string;
    if (flag(t.ispart)) {
      // A partition takes its columns from the parent.
      create =
        `${head} PARTITION OF ${qualified(text(t.parent_schema), text(t.parent_name))} ` +
        `${text(t.partbound)}${partKey}${options}`;
    } else {
      const lines = (columnsOf.get(oid) ?? []).map(c => {
        const parts = [qi(text(c.name)), text(c.typ)];
        if (c.coll) parts.push(`COLLATE ${qi(text(c.coll_schema))}.${qi(text(c.coll))}`);
        if (text(c.identity)) {
          parts.push(
            `GENERATED ${c.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY (${identityOptions(c)})`
          );
        } else if (text(c.generated)) {
          parts.push(
            `GENERATED ALWAYS AS (${text(c.def)}) ${c.generated === 'v' ? 'VIRTUAL' : 'STORED'}`
          );
        } else if (c.def !== null && c.def !== undefined) {
          parts.push(`DEFAULT ${text(c.def)}`);
        }
        if (flag(c.notnull) && !text(c.identity)) parts.push('NOT NULL');
        return `  ${parts.join(' ')}`;
      });
      create = `${head} (\n${lines.join(',\n')}\n)${partKey}${options}`;
    }
    const statements = [create];
    for (const k of keysOf.get(oid) ?? []) {
      statements.push(`ALTER TABLE ${name} ADD CONSTRAINT ${qi(text(k.name))} ${text(k.def)}`);
    }
    if (flag(t.rls)) statements.push(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`);
    if (flag(t.forcerls)) statements.push(`ALTER TABLE ${name} FORCE ROW LEVEL SECURITY`);
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readViews: Reader = async query => {
  const [views, cols] = await Promise.all([
    query(
      `SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name, c.relkind AS kind,
              pg_get_viewdef(c.oid, true) AS def, c.reloptions::text AS reloptions,
              c.relispopulated AS populated, obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${rel('c', `'v', 'm'`)}`
    ),
    query(
      `SELECT c.oid::text AS oid, a.attname AS name, col_description(c.oid, a.attnum) AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE ${rel('c', `'v', 'm'`)} ORDER BY c.oid, a.attnum`
    )
  ]);
  const colComments = new Map<string, Record<string, unknown>[]>();
  for (const r of cols.rows) {
    const list = colComments.get(text(r.oid)) ?? [];
    list.push(r);
    colComments.set(text(r.oid), list);
  }
  const out: DefMap = new Map();
  for (const v of views.rows) {
    const matview = v.kind === 'm';
    const ref: ObjectRef = {
      kind: matview ? 'matview' : 'view',
      schema: text(v.schema),
      name: text(v.name)
    };
    const name = qualified(ref.schema, ref.name);
    const body = text(v.def).replace(/;\s*$/, '');
    const create = matview
      ? `CREATE MATERIALIZED VIEW ${name}${withOptions(v.reloptions)} AS ${body} WITH ${flag(v.populated) ? '' : 'NO '}DATA`
      : `CREATE OR REPLACE VIEW ${name}${withOptions(v.reloptions)} AS ${body}`;
    const statements = [create];
    const what = matview ? 'MATERIALIZED VIEW' : 'VIEW';
    // CREATE OR REPLACE keeps the comments the old object had, so every one is written, NULL when the source has none.
    statements.push(commentOn(`${what} ${name}`, nullable(v.comment)));
    for (const c of colComments.get(text(v.oid)) ?? []) {
      statements.push(commentOn(`COLUMN ${name}.${qi(text(c.name))}`, nullable(c.comment)));
    }
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readProcs: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS schema, p.proname AS name, p.prokind AS kind,
            pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def,
            obj_description(p.oid, 'pg_proc') AS comment
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prokind IN ('f', 'p') AND ${USER_NS} AND ${notExt('pg_proc', 'p')}
        AND p.prolang NOT IN (SELECT oid FROM pg_language WHERE lanname = 'internal')`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const procedure = r.kind === 'p';
    const ref: ObjectRef = {
      kind: procedure ? 'procedure' : 'function',
      schema: text(r.schema),
      name: text(r.name),
      args: text(r.args)
    };
    const statements = [text(r.def).replace(/\s+$/, '')];
    statements.push(
      commentOn(
        `${procedure ? 'PROCEDURE' : 'FUNCTION'} ${qualified(ref.schema, ref.name)}(${text(r.args)})`,
        nullable(r.comment)
      )
    );
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readIndexes: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS schema, i.relname AS name, t.relname AS tbl, pg_get_indexdef(x.indexrelid) AS def,
            obj_description(x.indexrelid, 'pg_class') AS comment
       FROM pg_index x
       JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_class t ON t.oid = x.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE ${USER_NS} AND t.relkind IN ('r', 'p', 'm') AND ${notExt('pg_class', 't')} AND x.indisvalid
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = x.indexrelid AND d.deptype = 'i')
        AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = x.indexrelid)`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = {
      kind: 'index',
      schema: text(r.schema),
      name: text(r.name),
      table: tableIdOf({ schema: text(r.schema), name: text(r.tbl) })
    };
    // An index on a partitioned table prints `ON ONLY`: that makes an invalid shell the partitions are never attached to.
    const statements = [text(r.def).replace(/^(CREATE (?:UNIQUE )?INDEX .+? ON) ONLY /, '$1 ')];
    if (r.comment !== null) {
      statements.push(commentOn(`INDEX ${qualified(ref.schema, ref.name)}`, nullable(r.comment)));
    }
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readConstraints: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS schema, t.relname AS tbl, c.conname AS name, c.contype AS kind,
            pg_get_constraintdef(c.oid, true) AS def, obj_description(c.oid, 'pg_constraint') AS comment,
            CASE WHEN c.contype = 'x' THEN obj_description(c.conindid, 'pg_class') END AS index_comment
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE c.contype IN ('c', 'x', 'f') AND c.conislocal AND c.conparentid = 0
        AND ${USER_NS} AND t.relkind IN ('r', 'p') AND ${notExt('pg_class', 't')}`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = {
      kind: r.kind === 'f' ? 'foreign_key' : 'constraint',
      schema: text(r.schema),
      name: text(r.name),
      table: tableIdOf({ schema: text(r.schema), name: text(r.tbl) })
    };
    const statements = [
      `ALTER TABLE ${tableOf(ref)} ADD CONSTRAINT ${qi(ref.name)} ${text(r.def)}`
    ];
    if (r.comment !== null) {
      statements.push(
        commentOn(`CONSTRAINT ${qi(ref.name)} ON ${tableOf(ref)}`, nullable(r.comment))
      );
    }
    const indexComment = nullable(r.index_comment);
    if (indexComment !== null) {
      statements.push(commentOn(`INDEX ${qualified(ref.schema, ref.name)}`, indexComment));
    }
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readTriggers: Reader = async query => {
  const res = await query(
    `SELECT n.nspname AS schema, t.relname AS tbl, g.tgname AS name, pg_get_triggerdef(g.oid, true) AS def,
            g.tgenabled AS enabled, obj_description(g.oid, 'pg_trigger') AS comment
       FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE NOT g.tgisinternal AND g.tgparentid = 0 AND ${USER_NS}
        AND t.relkind IN ('r', 'p', 'v') AND ${notExt('pg_class', 't')}`
  );
  const out: DefMap = new Map();
  for (const r of res.rows) {
    const ref: ObjectRef = {
      kind: 'trigger',
      schema: text(r.schema),
      name: text(r.name),
      table: tableIdOf({ schema: text(r.schema), name: text(r.tbl) })
    };
    const statements = [text(r.def)];
    const state = text(r.enabled);
    // 'O' (enabled, the default) needs nothing; the others are the table's per-trigger switches.
    if (state === 'D')
      statements.push(`ALTER TABLE ${tableOf(ref)} DISABLE TRIGGER ${qi(ref.name)}`);
    else if (state === 'R')
      statements.push(`ALTER TABLE ${tableOf(ref)} ENABLE REPLICA TRIGGER ${qi(ref.name)}`);
    else if (state === 'A')
      statements.push(`ALTER TABLE ${tableOf(ref)} ENABLE ALWAYS TRIGGER ${qi(ref.name)}`);
    if (r.comment !== null) {
      statements.push(commentOn(`TRIGGER ${qi(ref.name)} ON ${tableOf(ref)}`, nullable(r.comment)));
    }
    // The state travels with the definition: ALWAYS and REPLICA triggers still fire under session_replication_role.
    out.set(refKey(ref), define(ref, statements, { meta: { enabled: state } }));
  }
  return out;
};

const POLICY_COMMAND: Record<string, string> = {
  '*': 'ALL',
  r: 'SELECT',
  a: 'INSERT',
  w: 'UPDATE',
  d: 'DELETE'
};

const readPolicies: Reader = async query => {
  const [policies, roles] = await Promise.all([
    query(
      `SELECT p.oid::text AS oid, n.nspname AS schema, t.relname AS tbl, p.polname AS name, p.polcmd AS cmd,
              p.polpermissive AS permissive, pg_get_expr(p.polqual, p.polrelid) AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS withcheck,
              obj_description(p.oid, 'pg_policy') AS comment
         FROM pg_policy p JOIN pg_class t ON t.oid = p.polrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE ${USER_NS} AND ${notExt('pg_class', 't')}`
    ),
    query(
      `SELECT p.oid::text AS oid, r.rolname AS role
         FROM pg_policy p CROSS JOIN LATERAL unnest(p.polroles) WITH ORDINALITY u(role, ord)
         LEFT JOIN pg_roles r ON r.oid = u.role ORDER BY p.oid, u.ord`
    )
  ]);
  const rolesOf = new Map<string, string[]>();
  for (const r of roles.rows) {
    const list = rolesOf.get(text(r.oid)) ?? [];
    list.push(r.role === null ? 'PUBLIC' : qi(text(r.role)));
    rolesOf.set(text(r.oid), list);
  }
  const out: DefMap = new Map();
  for (const r of policies.rows) {
    const ref: ObjectRef = {
      kind: 'policy',
      schema: text(r.schema),
      name: text(r.name),
      table: tableIdOf({ schema: text(r.schema), name: text(r.tbl) })
    };
    const to = (rolesOf.get(text(r.oid)) ?? ['PUBLIC']).join(', ');
    const sql =
      `CREATE POLICY ${qi(ref.name)} ON ${tableOf(ref)} AS ${flag(r.permissive) ? 'PERMISSIVE' : 'RESTRICTIVE'} ` +
      `FOR ${POLICY_COMMAND[text(r.cmd)] ?? 'ALL'} TO ${to}` +
      (r.qual !== null ? ` USING (${text(r.qual)})` : '') +
      (r.withcheck !== null ? ` WITH CHECK (${text(r.withcheck)})` : '');
    const statements = [sql];
    if (r.comment !== null) {
      statements.push(commentOn(`POLICY ${qi(ref.name)} ON ${tableOf(ref)}`, nullable(r.comment)));
    }
    out.set(refKey(ref), define(ref, statements));
  }
  return out;
};

const readComments: Reader = async query => {
  const [tables, columns, keys] = await Promise.all([
    query(
      `SELECT n.nspname AS schema, c.relname AS name, obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${rel('c', `'r', 'p'`)}
          AND EXISTS (SELECT 1 FROM pg_description d WHERE d.classoid = 'pg_class'::regclass AND d.objoid = c.oid)`
    ),
    query(
      `SELECT n.nspname AS schema, c.relname AS name, a.attname AS col, col_description(c.oid, a.attnum) AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE ${rel('c', `'r', 'p'`)} AND col_description(c.oid, a.attnum) IS NOT NULL
        ORDER BY 1, 2, a.attnum`
    ),
    // A primary or unique key is part of its table's definition. Its comment is not: a table is copied again when its
    // definition changes.
    query(
      `SELECT n.nspname AS schema, c.relname AS name, k.conname AS con,
              obj_description(k.oid, 'pg_constraint') AS comment, obj_description(k.conindid, 'pg_class') AS index_comment
         FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${rel('c', `'r', 'p'`)} AND k.contype IN ('p', 'u')
          AND (obj_description(k.oid, 'pg_constraint') IS NOT NULL OR obj_description(k.conindid, 'pg_class') IS NOT NULL)
        ORDER BY 1, 2, 3`
    )
  ]);
  const out: DefMap = new Map();
  const refOf = (r: Record<string, unknown>): ObjectRef => ({
    kind: 'comment',
    schema: text(r.schema),
    name: text(r.name),
    table: tableIdOf({ schema: text(r.schema), name: text(r.name) })
  });
  for (const r of tables.rows) {
    const ref = refOf(r);
    out.set(
      refKey(ref),
      define(ref, [commentOn(`TABLE ${qualified(ref.schema, ref.name)}`, nullable(r.comment))])
    );
  }
  const add = (ref: ObjectRef, on: string, comment: string | null) => {
    if (comment === null) return;
    const existing = out.get(refKey(ref));
    const statement = commentOn(on, comment);
    if (existing) {
      existing.statements!.push(statement);
      existing.ddl = existing.statements!.join(';\n');
      existing.signature = existing.ddl;
    } else {
      out.set(refKey(ref), define(ref, [statement]));
    }
  };
  for (const r of columns.rows) {
    const ref = refOf(r);
    add(ref, `COLUMN ${qualified(ref.schema, ref.name)}.${qi(text(r.col))}`, nullable(r.comment));
  }
  for (const r of keys.rows) {
    const ref = refOf(r);
    const key = qi(text(r.con));
    add(ref, `CONSTRAINT ${key} ON ${qualified(ref.schema, ref.name)}`, nullable(r.comment));
    // The index of a constraint has its name and its table's schema.
    add(ref, `INDEX ${qi(ref.schema ?? '')}.${key}`, nullable(r.index_comment));
  }
  return out;
};

const READERS: Partial<Record<ObjectKind, Reader>> = {
  schema: readSchemas,
  extension: readExtensions,
  type: readTypes,
  sequence: readSequences,
  table: readTables,
  view: readViews,
  matview: readViews,
  function: readProcs,
  procedure: readProcs,
  index: readIndexes,
  constraint: readConstraints,
  foreign_key: readConstraints,
  trigger: readTriggers,
  policy: readPolicies,
  comment: readComments
};

export async function readDefinitions(
  query: SqlQuery,
  refs: ObjectRef[],
  onUnreadable: (ref: ObjectRef, reason: string) => void
): Promise<DefMap> {
  // One catalog read per reader (views and matviews, functions and procedures, constraints and foreign keys share one).
  const readers = new Map<Reader, DefMap>();
  for (const kind of new Set(refs.map(r => r.kind))) {
    const reader = READERS[kind];
    if (reader && !readers.has(reader)) readers.set(reader, await reader(query));
  }
  const out: DefMap = new Map();
  for (const ref of refs) {
    const reader = READERS[ref.kind];
    const def = reader ? readers.get(reader)?.get(refKey(ref)) : undefined;
    if (def) out.set(refKey(ref), def);
    else onUnreadable(ref, 'its definition is no longer in the catalog');
  }
  return out;
}

// ── drop and create ─────────────────────────────────

/** A statement that removes the comments of a table, its columns and its keys (a stale one would otherwise stay). */
function resetComments(ref: ObjectRef): string {
  const schema = pgLiteral(ref.schema ?? '');
  const table = pgLiteral(ref.name);
  return (
    `DO $bk$ DECLARE r record; BEGIN ` +
    `EXECUTE format('COMMENT ON TABLE %I.%I IS NULL', ${schema}, ${table}); ` +
    `FOR r IN SELECT a.attname AS n FROM pg_attribute a WHERE a.attrelid = format('%I.%I', ${schema}, ${table})::regclass ` +
    `AND a.attnum > 0 AND NOT a.attisdropped LOOP ` +
    `EXECUTE format('COMMENT ON COLUMN %I.%I.%I IS NULL', ${schema}, ${table}, r.n); END LOOP; ` +
    `FOR r IN SELECT k.conname AS n FROM pg_constraint k WHERE k.conrelid = format('%I.%I', ${schema}, ${table})::regclass ` +
    `AND k.contype IN ('p', 'u') LOOP ` +
    `EXECUTE format('COMMENT ON CONSTRAINT %I ON %I.%I IS NULL', r.n, ${schema}, ${table}); ` +
    `EXECUTE format('COMMENT ON INDEX %I.%I IS NULL', ${schema}, r.n); END LOOP; END $bk$`
  );
}

export function dropStatement(ref: ObjectRef): string {
  const name = qualified(ref.schema, ref.name);
  switch (ref.kind) {
    case 'schema':
      return `DROP SCHEMA IF EXISTS ${qi(ref.name)}`;
    case 'extension':
      return `DROP EXTENSION IF EXISTS ${qi(ref.name)}`;
    case 'type':
      return `DROP TYPE IF EXISTS ${name}`;
    case 'sequence':
      return `DROP SEQUENCE IF EXISTS ${name}`;
    case 'table':
      return `DROP TABLE IF EXISTS ${name} CASCADE`;
    case 'view':
      return `DROP VIEW IF EXISTS ${name} CASCADE`;
    case 'matview':
      return `DROP MATERIALIZED VIEW IF EXISTS ${name} CASCADE`;
    case 'function':
      return `DROP FUNCTION IF EXISTS ${name}(${ref.args ?? ''})`;
    case 'procedure':
      return `DROP PROCEDURE IF EXISTS ${name}(${ref.args ?? ''})`;
    case 'index':
      return `DROP INDEX IF EXISTS ${name}`;
    case 'constraint':
    case 'foreign_key':
      return `ALTER TABLE IF EXISTS ${tableOf(ref)} DROP CONSTRAINT IF EXISTS ${qi(ref.name)}`;
    case 'trigger':
      return `DROP TRIGGER IF EXISTS ${qi(ref.name)} ON ${tableOf(ref)}`;
    case 'policy':
      return `DROP POLICY IF EXISTS ${qi(ref.name)} ON ${tableOf(ref)}`;
    case 'comment':
      return resetComments(ref);
    default:
      throw new Error(`PostgreSQL has no ${ref.kind} to drop.`);
  }
}

const CREATE_PATTERNS: Partial<Record<ObjectKind, RegExp>> = {
  schema: /^\s*CREATE\s+SCHEMA\b/i,
  extension: /^\s*CREATE\s+EXTENSION\b/i,
  type: /^\s*CREATE\s+(?:TYPE|DOMAIN)\b/i,
  sequence: /^\s*CREATE\s+SEQUENCE\b/i,
  table: /^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\b/i,
  view: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\b/i,
  matview: /^\s*CREATE\s+MATERIALIZED\s+VIEW\b/i,
  function: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i,
  procedure: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\b/i,
  index: /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i,
  constraint: /^\s*ALTER\s+TABLE\b.+\bADD\s+CONSTRAINT\b/is,
  foreign_key: /^\s*ALTER\s+TABLE\b.+\bADD\s+CONSTRAINT\b/is,
  trigger: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/i,
  policy: /^\s*CREATE\s+POLICY\b/i,
  comment: /^\s*COMMENT\s+ON\b/i
};

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[^\s."]+)`;

/** The statements that may follow a definition's CREATE: comments, and a table's constraint, trigger and RLS switches. */
const FOLLOW_UP = new RegExp(
  String.raw`^\s*(?:COMMENT\s+ON\b|ALTER\s+TABLE\s+${IDENT}(?:\.${IDENT})?\s+(?:ADD\s+CONSTRAINT|ENABLE|DISABLE|FORCE)\b)`,
  'i'
);

/** Only a statement of the expected form is ever run on the destination: the text comes from the source server. */
export function assertPgStatements(def: ObjectDefinition): void {
  const [first, ...rest] = def.statements ?? [def.ddl];
  const pattern = CREATE_PATTERNS[def.ref.kind];
  if (!pattern || !pattern.test(first)) {
    throw new Error(
      `Refused to run the definition of ${def.ref.kind} ${def.ref.name}: it is not a CREATE statement of that kind.`
    );
  }
  for (const statement of rest) {
    if (!FOLLOW_UP.test(statement)) {
      throw new Error(
        `Refused to run part of the definition of ${def.ref.kind} ${def.ref.name}: it is not an expected statement.`
      );
    }
  }
}

/** Lets the sequences a table owns outlive it; the run puts the ownership back once the table is rebuilt. */
function detachOwnedSequences(ref: ObjectRef): string {
  const table = pgLiteral(qualified(ref.schema, ref.name));
  return (
    `DO $bk$ DECLARE r record; BEGIN ` +
    `FOR r IN SELECT format('%I.%I', sn.nspname, s.relname) AS seq FROM pg_depend d ` +
    `JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' JOIN pg_namespace sn ON sn.oid = s.relnamespace ` +
    `WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'a' ` +
    `AND d.refobjid = to_regclass(${table}) LOOP ` +
    `EXECUTE 'ALTER SEQUENCE ' || r.seq || ' OWNED BY NONE'; END LOOP; END $bk$`
  );
}

const code = (err: unknown): string | undefined => (err as { code?: string } | null)?.code;

/** Brings one object on the destination to its definition: drops what is there when it cannot be altered, then creates it. */
export async function createObject(
  query: SqlQuery,
  def: ObjectDefinition,
  existing?: ObjectDefinition
): Promise<void> {
  assertPgStatements(def);
  const statements = def.statements ?? [def.ddl];
  const { ref } = def;
  const run = async (list: string[]) => {
    for (const sql of list) await query(sql);
  };

  switch (ref.kind) {
    case 'schema':
    case 'comment':
      if (ref.kind === 'comment' && existing) await query(dropStatement(ref));
      return run(statements);

    case 'extension': {
      const schema = text(def.meta?.schema);
      if (existing && text(existing.meta?.schema) !== schema) {
        return run([`ALTER EXTENSION ${qi(ref.name)} SET SCHEMA ${qi(schema)}`]);
      }
      return run(statements);
    }

    case 'type': {
      const kind = def.meta?.type;
      if (existing && existing.meta?.type === kind) {
        if (kind === 'enum') return alterEnum(query, def, existing);
        // A type in use cannot be dropped, so whatever can be changed in place is.
        if (kind === 'domain' && existing.meta?.body === def.meta?.body) {
          return run(levelNotes(def, existing));
        }
        if (kind === 'composite') {
          const have = (existing.meta?.attributes as string[]) ?? [];
          const wanted = (def.meta?.attributes as string[]) ?? [];
          if (have.every((attribute, i) => wanted[i] === attribute)) {
            const name = qualified(ref.schema, ref.name);
            // CASCADE changes the tables that use the type; their rows are compared and repaired afterwards.
            return run([
              ...wanted
                .slice(have.length)
                .map(a => `ALTER TYPE ${name} ADD ATTRIBUTE ${a} CASCADE`),
              ...levelNotes(def, existing)
            ]);
          }
        }
      }
      if (existing) await query(dropStatement(ref));
      return run(statements);
    }

    case 'sequence': {
      // A serial default depends on the sequence, so it is altered rather than dropped. Its value is synced at the end.
      if (existing) return run([text(def.meta?.alter), text(def.meta?.comment)]);
      // Present but unread (so not "existing") is aligned by the ALTER that follows.
      return run([
        statements[0].replace(/^(\s*CREATE\s+SEQUENCE)\b/i, '$1 IF NOT EXISTS'),
        text(def.meta?.alter),
        text(def.meta?.comment)
      ]);
    }

    case 'view':
    case 'function':
    case 'procedure': {
      if (!existing) return run(statements);
      try {
        // CREATE OR REPLACE keeps everything that depends on it, when the new definition is compatible.
        return await run(statements);
      } catch (err) {
        // 42P16 / 42P13: another column list, another return type. Only then is it dropped (and its dependents with it).
        if (code(err) !== '42P16' && code(err) !== '42P13') throw err;
        await query(dropStatement(ref));
        return run(statements);
      }
    }

    case 'table':
      // DROP TABLE takes the sequences it owns (serial columns) with it, and the new table's defaults need them.
      await query(detachOwnedSequences(ref));
      await query(dropStatement(ref));
      return run(statements);

    default:
      // Indexes, constraints, triggers and policies are replaced. Dropped first even when nothing was read
      // for them: one that exists unread would make the CREATE fail.
      await query(dropStatement(ref));
      return run(statements);
  }
}

/** `ALTER TYPE ... ADD VALUE` for labels the destination lacks; refuses a change it cannot make without losing data. */
async function alterEnum(
  query: SqlQuery,
  def: ObjectDefinition,
  existing: ObjectDefinition
): Promise<void> {
  const wanted = (def.meta?.labels as string[]) ?? [];
  const have = (existing.meta?.labels as string[]) ?? [];
  const name = qualified(def.ref.schema, def.ref.name);
  const comment = commentOn(`TYPE ${name}`, nullable(def.meta?.comment));

  // Labels renamed on the source: the same position, a name that is on one side only.
  const differing = have.map((label, i) => i).filter(i => have[i] !== wanted[i]);
  if (
    have.length === wanted.length &&
    differing.length > 0 &&
    differing.every(i => !wanted.includes(have[i]) && !have.includes(wanted[i]))
  ) {
    for (const i of differing) {
      await query(
        `ALTER TYPE ${name} RENAME VALUE ${pgLiteral(have[i])} TO ${pgLiteral(wanted[i])}`
      );
    }
    await query(comment);
    return;
  }

  const keep = have.filter(l => wanted.includes(l));
  const sameOrder = keep.every((l, i) => wanted.filter(w => keep.includes(w))[i] === l);
  if (keep.length !== have.length || !sameOrder) {
    throw new Error(
      `The enum ${name} cannot be brought level in place: the destination has labels the source does not (or in another order), and PostgreSQL cannot remove or reorder labels. Drop the type on the destination to recreate it (its columns go with it, and are copied again).`
    );
  }
  let previous: string | null = null;
  for (const label of wanted) {
    if (!have.includes(label)) {
      await query(
        previous === null
          ? `ALTER TYPE ${name} ADD VALUE IF NOT EXISTS ${pgLiteral(label)} BEFORE ${pgLiteral(wanted.find(l => have.includes(l)) ?? label)}`
          : `ALTER TYPE ${name} ADD VALUE IF NOT EXISTS ${pgLiteral(label)} AFTER ${pgLiteral(previous)}`
      );
    }
    previous = label;
  }
  await query(comment);
}

// ── a table's shape ─────────────────────────────────

export async function readShape(
  query: SqlQuery,
  table: ObjectRef
): Promise<{ columns: MirrorColumn[]; keyColumns: MirrorColumn[] | null }> {
  const regclass = pgLiteral(qualified(table.schema, table.name));
  const relkind = (
    await query(`SELECT relkind AS k FROM pg_class WHERE oid = ${regclass}::regclass`)
  ).rows[0]?.k;
  // A partitioned parent holds no rows of its own: its partitions are tables of their own and are synced one by one.
  if (relkind === 'p') return { columns: [], keyColumns: null };

  const cols = await query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS typ, a.attidentity AS identity,
            a.attnotnull AS notnull, a.attnum AS num
       FROM pg_attribute a
      WHERE a.attrelid = ${regclass}::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      ORDER BY a.attnum`
  );
  const columns: MirrorColumn[] = cols.rows.map(r => ({
    name: text(r.name),
    type: text(r.typ),
    identity: text(r.identity) !== ''
  }));
  const idx = await query(
    `SELECT i.indexrelid::text AS idx, i.indisprimary AS pk, k.ord::int AS seq, a.attname AS col
       FROM pg_index i
       CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      WHERE i.indrelid = ${regclass}::regclass AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
        AND i.indexprs IS NULL AND k.ord <= i.indnkeyatts AND k.attnum > 0
        AND NOT EXISTS (
              SELECT 1 FROM unnest(i.indkey::int2[]) WITH ORDINALITY z(attnum, ord)
                JOIN pg_attribute b ON b.attrelid = i.indrelid AND b.attnum = z.attnum
               WHERE z.ord <= i.indnkeyatts AND NOT b.attnotnull)
      ORDER BY i.indexrelid, k.ord`
  );
  return { columns, keyColumns: pickKey(idx.rows, columns) };
}

/** The primary key, else the unique index with the fewest columns, then the smallest name. */
export function pickKey(
  rows: Record<string, unknown>[],
  columns: MirrorColumn[]
): MirrorColumn[] | null {
  const byName = new Map(columns.map(c => [c.name, c]));
  const indexes = new Map<string, { pk: boolean; cols: string[] }>();
  for (const r of rows) {
    const id = text(r.idx);
    const entry = indexes.get(id) ?? { pk: flag(r.pk), cols: [] };
    entry.cols.push(text(r.col));
    indexes.set(id, entry);
  }
  const usable = [...indexes.entries()]
    .map(([id, e]) => ({ id, pk: e.pk, cols: e.cols.map(c => byName.get(c)) }))
    .filter((e): e is { id: string; pk: boolean; cols: MirrorColumn[] } => e.cols.every(Boolean));
  if (usable.length === 0) return null;
  usable.sort(
    (a, b) =>
      Number(b.pk) - Number(a.pk) || a.cols.length - b.cols.length || a.id.localeCompare(b.id)
  );
  return usable[0].cols;
}

export async function tableStats(query: SqlQuery): Promise<Map<string, number>> {
  const res = await query(
    `SELECT n.nspname AS schema, c.relname AS name,
            CASE WHEN c.reltuples > 0 THEN pg_relation_size(c.oid) / c.reltuples ELSE 0 END::float8::text AS avg_len
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND ${USER_NS}`
  );
  return new Map(
    res.rows.map(r => [
      tableIdOf({ schema: text(r.schema), name: text(r.name) }),
      Number(r.avg_len) || 0
    ])
  );
}
