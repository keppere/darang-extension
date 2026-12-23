import { describe, it, expect } from 'vitest';
import type { SqlQuery } from '@host/main/backup';
import {
  refKey,
  refLabel,
  namespaceKey,
  tableIdOf,
  type ObjectDefinition,
  type ObjectRef
} from '@host/main/backup';
import {
  assertPgStatements,
  createObject,
  dropStatement,
  pickKey,
  readDefinitions,
  tableNameOf
} from './pgObjects';

/** A query function that answers by what the SQL asks for, and remembers everything it was sent. */
function script(answers: [RegExp, Record<string, unknown>[]][]): SqlQuery & { sent: string[] } {
  const sent: string[] = [];
  const fn = (async (sql: string) => {
    sent.push(sql);
    for (const [pattern, rows] of answers) if (pattern.test(sql)) return { rows };
    return { rows: [] };
  }) as SqlQuery & { sent: string[] };
  fn.sent = sent;
  return fn;
}

const def = (
  ref: ObjectRef,
  statements: string[],
  extra: Partial<ObjectDefinition> = {}
): ObjectDefinition => ({
  ref,
  ddl: statements.join(';\n'),
  statements,
  signature: statements.join(';\n'),
  ...extra
});

describe('object identity', () => {
  it('names a table by schema.name and keeps equal names in two schemas apart', () => {
    expect(tableIdOf({ schema: 'app', name: 'orders' })).toBe('app.orders');
    expect(tableIdOf({ name: 'orders' })).toBe('orders');
    expect(refKey({ kind: 'table', schema: 'a', name: 't' })).not.toBe(
      refKey({ kind: 'table', schema: 'b', name: 't' })
    );
  });

  it('keeps a table’s triggers apart, and overloaded functions apart', () => {
    const trg = (table: string): ObjectRef => ({
      kind: 'trigger',
      schema: 's',
      table: `s.${table}`,
      name: 'audit'
    });
    expect(refKey(trg('a'))).not.toBe(refKey(trg('b')));
    const fn = (args: string): ObjectRef => ({ kind: 'function', schema: 's', name: 'add', args });
    expect(refKey(fn('integer, integer'))).not.toBe(refKey(fn('numeric, numeric')));
    expect(refLabel(fn('integer'))).toBe('function s.add(integer)');
  });

  it('puts tables, views, sequences and indexes of one schema in one namespace', () => {
    const t = namespaceKey({ kind: 'table', schema: 's', name: 'x' });
    expect(namespaceKey({ kind: 'view', schema: 's', name: 'x' })).toBe(t);
    expect(namespaceKey({ kind: 'sequence', schema: 's', name: 'x' })).toBe(t);
    expect(namespaceKey({ kind: 'table', schema: 'other', name: 'x' })).not.toBe(t);
  });

  it('reads the bare table name back from a child’s table id, even when the schema has a dot', () => {
    expect(tableNameOf({ kind: 'index', schema: 'a.b', name: 'i', table: 'a.b.t.x' })).toBe('t.x');
  });
});

describe('dropStatement', () => {
  it('drops by kind, qualified, with the dependents of a table or view going too', () => {
    expect(dropStatement({ kind: 'table', schema: 'app', name: 'o' })).toBe(
      'DROP TABLE IF EXISTS "app"."o" CASCADE'
    );
    expect(dropStatement({ kind: 'view', schema: 'app', name: 'v' })).toBe(
      'DROP VIEW IF EXISTS "app"."v" CASCADE'
    );
    expect(dropStatement({ kind: 'matview', schema: 'app', name: 'm' })).toBe(
      'DROP MATERIALIZED VIEW IF EXISTS "app"."m" CASCADE'
    );
    expect(dropStatement({ kind: 'type', schema: 'app', name: 't' })).toBe(
      'DROP TYPE IF EXISTS "app"."t"'
    );
    expect(dropStatement({ kind: 'schema', name: 'app' })).toBe('DROP SCHEMA IF EXISTS "app"');
  });

  it('names the overload of a function', () => {
    expect(
      dropStatement({ kind: 'function', schema: 's', name: 'add', args: 'integer, integer' })
    ).toBe('DROP FUNCTION IF EXISTS "s"."add"(integer, integer)');
    expect(dropStatement({ kind: 'procedure', schema: 's', name: 'p', args: '' })).toBe(
      'DROP PROCEDURE IF EXISTS "s"."p"()'
    );
  });

  it('drops what belongs to a table through the table', () => {
    const t = { schema: 'my "s"', table: 'my "s".t u', name: 'it' };
    expect(dropStatement({ kind: 'constraint', ...t })).toBe(
      'ALTER TABLE IF EXISTS "my ""s"""."t u" DROP CONSTRAINT IF EXISTS "it"'
    );
    expect(dropStatement({ kind: 'trigger', ...t })).toBe(
      'DROP TRIGGER IF EXISTS "it" ON "my ""s"""."t u"'
    );
    expect(dropStatement({ kind: 'policy', ...t })).toBe(
      'DROP POLICY IF EXISTS "it" ON "my ""s"""."t u"'
    );
    expect(dropStatement({ kind: 'index', schema: 's', name: 'i' })).toBe(
      'DROP INDEX IF EXISTS "s"."i"'
    );
  });

  it('clears the comments of a table and of every column of it, with the names as literals', () => {
    const sql = dropStatement({
      kind: 'comment',
      schema: "o'brien",
      name: 't',
      table: "o'brien.t"
    });
    expect(sql).toContain(`'o''brien'`);
    expect(sql).toContain('COMMENT ON TABLE %I.%I IS NULL');
    expect(sql).toContain('COMMENT ON COLUMN %I.%I.%I IS NULL');
  });
});

describe('assertPgStatements', () => {
  const table: ObjectRef = { kind: 'table', schema: 's', name: 't' };

  it('accepts the statements a definition is made of', () => {
    expect(() =>
      assertPgStatements(
        def(table, [
          'CREATE TABLE "s"."t" (\n  "id" integer NOT NULL\n)',
          'ALTER TABLE "s"."t" ADD CONSTRAINT "t_pkey" PRIMARY KEY (id)',
          'ALTER TABLE "s"."t" ENABLE ROW LEVEL SECURITY',
          'ALTER TABLE "s"."t" FORCE ROW LEVEL SECURITY'
        ])
      )
    ).not.toThrow();
    expect(() =>
      assertPgStatements(
        def({ kind: 'trigger', schema: 's', table: 's.my t', name: 'x' }, [
          'CREATE TRIGGER x AFTER INSERT ON s."my t" FOR EACH ROW EXECUTE FUNCTION s.f()',
          'ALTER TABLE "s"."my t" DISABLE TRIGGER "x"'
        ])
      )
    ).not.toThrow();
  });

  it('refuses a statement of the wrong kind or one that is not a known follow-up', () => {
    expect(() => assertPgStatements(def(table, ['DROP DATABASE x']))).toThrow(
      /not a CREATE statement/
    );
    expect(() => assertPgStatements(def(table, ['CREATE VIEW "s"."t" AS SELECT 1']))).toThrow(
      /not a CREATE statement/
    );
    expect(() =>
      assertPgStatements(def(table, ['CREATE TABLE "s"."t" (a int)', 'DROP TABLE other']))
    ).toThrow(/not an expected statement/);
    expect(() =>
      assertPgStatements(
        def(table, ['CREATE TABLE "s"."t" (a int)', 'ALTER TABLE s.t OWNER TO evil'])
      )
    ).toThrow(/not an expected statement/);
  });
});

describe('pickKey', () => {
  const columns = ['a', 'b', 'c'].map(name => ({ name, type: 'int' }));
  it('prefers the primary key, then the shortest unique index', () => {
    const rows = [
      { idx: '1', pk: 'f', col: 'a' },
      { idx: '1', pk: 'f', col: 'b' },
      { idx: '2', pk: 'f', col: 'c' },
      { idx: '3', pk: 't', col: 'a' },
      { idx: '3', pk: 't', col: 'b' }
    ];
    expect(pickKey(rows, columns)?.map(c => c.name)).toEqual(['a', 'b']);
    expect(
      pickKey(
        rows.filter(r => r.pk === 'f'),
        columns
      )?.map(c => c.name)
    ).toEqual(['c']);
  });

  it('ignores an index on a column that is not copied, and returns null without any', () => {
    expect(pickKey([{ idx: '1', pk: 'f', col: 'generated' }], columns)).toBeNull();
    expect(pickKey([], columns)).toBeNull();
  });
});

describe('table definitions', () => {
  const query = script([
    [
      /FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace\s+WHERE c.relkind IN \('r', 'p'\)/,
      [
        {
          oid: '1',
          schema: 'app',
          name: 'orders',
          kind: 'r',
          persistence: 'p',
          ispart: 'f',
          rls: 't',
          forcerls: 'f',
          reloptions: '{fillfactor=70}'
        },
        {
          oid: '2',
          schema: 'app',
          name: 'orders_2024',
          kind: 'r',
          persistence: 'u',
          ispart: 't',
          rls: 'f',
          forcerls: 'f',
          partbound: "FOR VALUES FROM ('2024-01-01') TO ('2025-01-01')",
          parent_schema: 'app',
          parent_name: 'part'
        }
      ]
    ],
    [
      /FROM pg_attribute a/,
      [
        {
          oid: '1',
          name: 'id',
          typ: 'bigint',
          notnull: 't',
          identity: 'a',
          generated: '',
          def: null,
          seqstart: '1000',
          seqincrement: '1',
          seqmin: '1',
          seqmax: '9223372036854775807',
          seqcache: '1',
          seqcycle: 'f'
        },
        {
          oid: '1',
          name: 'note',
          typ: 'text',
          notnull: 'f',
          identity: '',
          generated: '',
          def: "'x'::text",
          coll: 'C',
          coll_schema: 'pg_catalog'
        },
        {
          oid: '1',
          name: 'double',
          typ: 'integer',
          notnull: 'f',
          identity: '',
          generated: 's',
          def: '(id * 2)'
        },
        {
          oid: '1',
          name: 'name "q"',
          typ: 'character varying(10)',
          notnull: 't',
          identity: '',
          generated: '',
          def: null
        }
      ]
    ],
    [/FROM pg_constraint c/, [{ oid: '1', name: 'orders_pkey', def: 'PRIMARY KEY (id)' }]]
  ]);

  it('assembles a table from its columns, identity, defaults, generated columns, key and flags', async () => {
    const refs: ObjectRef[] = [{ kind: 'table', schema: 'app', name: 'orders' }];
    const defs = await readDefinitions(query, refs, () => {});
    const d = defs.get(refKey(refs[0]))!;
    expect(d.statements![0]).toBe(
      `CREATE TABLE "app"."orders" (\n` +
        `  "id" bigint GENERATED ALWAYS AS IDENTITY (START WITH 1000 INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 CACHE 1 NO CYCLE),\n` +
        `  "note" text COLLATE "pg_catalog"."C" DEFAULT 'x'::text,\n` +
        `  "double" integer GENERATED ALWAYS AS ((id * 2)) STORED,\n` +
        `  "name ""q""" character varying(10) NOT NULL\n` +
        `) WITH (fillfactor=70)`
    );
    expect(d.statements!.slice(1)).toEqual([
      'ALTER TABLE "app"."orders" ADD CONSTRAINT "orders_pkey" PRIMARY KEY (id)',
      'ALTER TABLE "app"."orders" ENABLE ROW LEVEL SECURITY'
    ]);
  });

  it('writes a partition as PARTITION OF its parent, without columns, and keeps UNLOGGED', async () => {
    const refs: ObjectRef[] = [{ kind: 'table', schema: 'app', name: 'orders_2024' }];
    const defs = await readDefinitions(query, refs, () => {});
    expect(defs.get(refKey(refs[0]))!.statements![0]).toBe(
      `CREATE UNLOGGED TABLE "app"."orders_2024" PARTITION OF "app"."part" FOR VALUES FROM ('2024-01-01') TO ('2025-01-01')`
    );
  });

  it('reports an object that vanished from the catalog instead of inventing a definition', async () => {
    const lost: string[] = [];
    const refs: ObjectRef[] = [{ kind: 'table', schema: 'app', name: 'gone' }];
    const defs = await readDefinitions(query, refs, (ref, why) => lost.push(`${ref.name}: ${why}`));
    expect(defs.size).toBe(0);
    expect(lost).toEqual(['gone: its definition is no longer in the catalog']);
  });
});

describe('createObject', () => {
  it('creates a missing view, and replaces an existing one in place when it can', async () => {
    const view: ObjectRef = { kind: 'view', schema: 's', name: 'v' };
    const d = def(view, ['CREATE OR REPLACE VIEW "s"."v" AS SELECT 1 AS a']);
    const q = script([]);
    await createObject(q, d, def(view, ['old']));
    expect(q.sent).toEqual(['CREATE OR REPLACE VIEW "s"."v" AS SELECT 1 AS a']);
  });

  it('drops and creates a view only when its columns changed (42P16)', async () => {
    const view: ObjectRef = { kind: 'view', schema: 's', name: 'v' };
    const d = def(view, ['CREATE OR REPLACE VIEW "s"."v" AS SELECT 1 AS a']);
    const sent: string[] = [];
    let first = true;
    const q = (async (sql: string) => {
      sent.push(sql);
      if (first && sql.startsWith('CREATE OR REPLACE')) {
        first = false;
        throw Object.assign(new Error('cannot change data type of view column'), { code: '42P16' });
      }
      return { rows: [] };
    }) as SqlQuery;
    await createObject(q, d, def(view, ['old']));
    expect(sent).toEqual([
      'CREATE OR REPLACE VIEW "s"."v" AS SELECT 1 AS a',
      'DROP VIEW IF EXISTS "s"."v" CASCADE',
      'CREATE OR REPLACE VIEW "s"."v" AS SELECT 1 AS a'
    ]);
  });

  it('does not hide any other error behind a drop', async () => {
    const view: ObjectRef = { kind: 'view', schema: 's', name: 'v' };
    const q = (async () => {
      throw Object.assign(new Error('relation "s.t" does not exist'), { code: '42P01' });
    }) as SqlQuery;
    await expect(
      createObject(q, def(view, ['CREATE OR REPLACE VIEW "s"."v" AS SELECT 1']), def(view, ['x']))
    ).rejects.toThrow(/does not exist/);
  });

  it('replaces a table by dropping it first, even when it was not read', async () => {
    const t: ObjectRef = { kind: 'table', schema: 's', name: 't' };
    const q = script([]);
    await createObject(
      q,
      def(t, [
        'CREATE TABLE "s"."t" (a int)',
        'ALTER TABLE "s"."t" ADD CONSTRAINT "k" PRIMARY KEY (a)'
      ])
    );
    expect(q.sent).toEqual([
      expect.stringContaining('OWNED BY NONE'),
      'DROP TABLE IF EXISTS "s"."t" CASCADE',
      'CREATE TABLE "s"."t" (a int)',
      'ALTER TABLE "s"."t" ADD CONSTRAINT "k" PRIMARY KEY (a)'
    ]);
  });

  it('adds the labels an enum lacks, in place, and refuses a change it cannot make without data loss', async () => {
    const e: ObjectRef = { kind: 'type', schema: 's', name: 'mood' };
    const make = (labels: string[]) =>
      def(e, ['CREATE TYPE "s"."mood" AS ENUM (...)'], {
        meta: { type: 'enum', labels, comment: null }
      });
    const q = script([]);
    await createObject(q, make(['sad', 'ok', 'happy', 'ecstatic']), make(['sad', 'ok', 'happy']));
    expect(q.sent[0]).toBe(
      `ALTER TYPE "s"."mood" ADD VALUE IF NOT EXISTS 'ecstatic' AFTER 'happy'`
    );
    const q2 = script([]);
    await createObject(q2, make(['new', 'sad', 'ok']), make(['sad', 'ok']));
    expect(q2.sent[0]).toBe(`ALTER TYPE "s"."mood" ADD VALUE IF NOT EXISTS 'new' BEFORE 'sad'`);
    await expect(
      createObject(script([]), make(['ok', 'sad']), make(['sad', 'ok']))
    ).rejects.toThrow(/cannot be brought level/);
    await expect(createObject(script([]), make(['sad']), make(['sad', 'ok']))).rejects.toThrow(
      /cannot be brought level/
    );
  });

  it('alters an existing sequence instead of dropping it (a default depends on it)', async () => {
    const s: ObjectRef = { kind: 'sequence', schema: 's', name: 'q' };
    const d = def(s, ['CREATE SEQUENCE "s"."q" AS bigint'], {
      meta: {
        alter: 'ALTER SEQUENCE "s"."q" AS bigint INCREMENT BY 1',
        comment: `COMMENT ON SEQUENCE "s"."q" IS NULL`
      }
    });
    const q = script([]);
    await createObject(q, d, def(s, ['old']));
    expect(q.sent).toEqual([
      'ALTER SEQUENCE "s"."q" AS bigint INCREMENT BY 1',
      'COMMENT ON SEQUENCE "s"."q" IS NULL'
    ]);
    const created = script([]);
    await createObject(created, d);
    expect(created.sent[0]).toBe('CREATE SEQUENCE IF NOT EXISTS "s"."q" AS bigint');
  });

  it('refuses to run a definition that is not of the kind it claims', async () => {
    const t: ObjectRef = { kind: 'table', schema: 's', name: 't' };
    await expect(createObject(script([]), def(t, ['DROP SCHEMA public CASCADE']))).rejects.toThrow(
      /Refused/
    );
  });
});
