import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import type { ColumnDefinition, IndexDefinition, TableDefinition } from '@shared/types/query.types';
import { buildPostgresPreviewSQL } from '../shared/postgresSqlBuilder';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const PG_TEST_URL =
  process.env.PG_TEST_URL || process.env.POSTGRES_TEST_URL || process.env.POSTGRES_TEST;

const TABLE = 'darang_table_ddl';

const column = (over: Partial<ColumnDefinition> & { name: string }): ColumnDefinition => ({
  type: 'INTEGER',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...over
});

const index = (over: Partial<IndexDefinition> & { name: string }): IndexDefinition => ({
  columns: ['a'],
  unique: false,
  indexType: 'BTREE',
  isPrimary: false,
  ...over
});

const table = (columns: ColumnDefinition[], indexes: IndexDefinition[] = []): TableDefinition => ({
  name: TABLE,
  columns,
  indexes
});

const COLUMNS = [
  column({ name: 'a' }),
  column({ name: 'b' }),
  column({ name: 't', type: 'TEXT', length: undefined })
];

/** One index of every form the editor can describe. */
const EVERY_FORM = [
  index({ name: 'ddl_partial', columns: ['b'], predicate: 'a > 0' }),
  index({ name: 'ddl_desc', columns: ['a', 'b'], descending: [false, true] }),
  index({ name: 'ddl_expr', columns: ['lower(t)'], expressions: [true], unique: true }),
  index({ name: 'ddl_cover', columns: ['a'], includeColumns: ['b'] })
];

const EVERY_FORM_IN_SERVER = [
  `CREATE INDEX ddl_cover ON public.${TABLE} USING btree (a) INCLUDE (b)`,
  `CREATE INDEX ddl_desc ON public.${TABLE} USING btree (a, b DESC)`,
  `CREATE UNIQUE INDEX ddl_expr ON public.${TABLE} USING btree (lower(t))`,
  `CREATE INDEX ddl_partial ON public.${TABLE} USING btree (b) WHERE (a > 0)`
];

describe.skipIf(!PG_TEST_URL)('PostgreSQLAdapter — what a table save runs', () => {
  const url = new URL(PG_TEST_URL ?? 'postgresql://postgres@127.0.0.1:5432/darang_test');
  const database = url.pathname.slice(1);
  const adapter = new PostgreSQLAdapter();
  let admin: Client;

  beforeAll(async () => {
    const password = decodeURIComponent(url.password);
    const server = { host: url.hostname, port: Number(url.port) || 5432, user: url.username };
    admin = new Client({ ...server, password, database });
    await admin.connect();
    await adapter.connect(
      { id: 'pg-table-ddl', name: 'Table DDL', dialect: 'postgresql', ...server, database },
      password
    );
  });

  afterAll(async () => {
    await admin?.query(`DROP TABLE IF EXISTS "${TABLE}"`);
    await admin?.end();
    await adapter.disconnect();
  });

  beforeEach(async () => {
    await admin.query(`DROP TABLE IF EXISTS "${TABLE}"`);
  });

  const indexDefs = async () => {
    const res = await admin.query<{ def: string }>(
      `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
       WHERE indrelid = $1::regclass ORDER BY 1`,
      [TABLE]
    );
    return res.rows.map(r => r.def).sort();
  };
  const sorted = (defs: string[]) => [...defs].sort();

  /** The table as the editor loads it. */
  const loaded = async (): Promise<TableDefinition> => ({
    name: TABLE,
    columns: (await adapter.getColumns(database, TABLE)).map(c => ({
      ...c,
      originalName: c.name,
      isUnique: c.isUnique ?? false
    })),
    indexes: (await adapter.getIndexes(database, TABLE)).map(i => ({
      ...i,
      indexType: i.type as IndexDefinition['indexType'],
      isPrimary: i.name.endsWith('_pkey')
    }))
  });

  it('creates every form of index with a new table', async () => {
    await adapter.createTable(database, table(COLUMNS, EVERY_FORM));
    expect(await indexDefs()).toEqual(sorted(EVERY_FORM_IN_SERVER));
  });

  it('adds every form of index to an existing table, and the preview makes the same ones', async () => {
    await admin.query(`CREATE TABLE "${TABLE}" (a int, b int, t text)`);
    const before = await loaded();
    const wanted = { ...before, indexes: EVERY_FORM };

    await adapter.editTable(database, TABLE, wanted);
    expect(await indexDefs()).toEqual(sorted(EVERY_FORM_IN_SERVER));

    await admin.query(`DROP TABLE "${TABLE}"; CREATE TABLE "${TABLE}" (a int, b int, t text)`);
    await admin.query(buildPostgresPreviewSQL(wanted, 'edit', before));
    expect(await indexDefs()).toEqual(sorted(EVERY_FORM_IN_SERVER));
  });

  it('keeps the condition of a unique partial index that is renamed', async () => {
    await admin.query(`
      CREATE TABLE "${TABLE}" (a int, b int);
      CREATE UNIQUE INDEX ddl_live ON "${TABLE}" (a) WHERE b IS NULL;
      INSERT INTO "${TABLE}" VALUES (1, 1), (1, 2), (1, NULL)`);
    const before = await loaded();
    await adapter.editTable(database, TABLE, {
      ...before,
      indexes: before.indexes.map(i => ({ ...i, name: 'ddl_live2' }))
    });
    expect(await indexDefs()).toEqual([
      `CREATE UNIQUE INDEX ddl_live2 ON public.${TABLE} USING btree (a) WHERE (b IS NULL)`
    ]);
  });

  it('rebuilds an index whose condition changed and leaves the others alone', async () => {
    await adapter.createTable(database, table(COLUMNS, EVERY_FORM));
    const oids = async () => {
      const res = await admin.query<{ name: string; oid: number }>(
        `SELECT indexrelid::regclass::text AS name, indexrelid AS oid FROM pg_index
         WHERE indrelid = $1::regclass`,
        [TABLE]
      );
      return new Map(res.rows.map(r => [r.name, r.oid]));
    };
    const oidsBefore = await oids();
    const before = await loaded();
    await adapter.editTable(database, TABLE, {
      ...before,
      indexes: before.indexes.map(i =>
        i.name === 'ddl_partial' ? { ...i, predicate: 'a > 5' } : i
      )
    });
    const oidsAfter = await oids();
    const rebuilt = [...oidsBefore].filter(([name, oid]) => oidsAfter.get(name) !== oid);
    expect(rebuilt.map(([name]) => name)).toEqual(['ddl_partial']);
    expect(await indexDefs()).toContain(
      `CREATE INDEX ddl_partial ON public.${TABLE} USING btree (b) WHERE (a > 5)`
    );
  });

  it('writes a default that holds an apostrophe, on a new and on a changed table', async () => {
    await adapter.createTable(
      database,
      table([column({ name: 't', type: 'TEXT', defaultValue: "it's" })])
    );
    const storedDefault = async () => (await adapter.getColumns(database, TABLE))[0].defaultValue;
    expect(await storedDefault()).toBe("'it''s'::text");

    const before = await loaded();
    await adapter.editTable(database, TABLE, {
      ...before,
      columns: [{ ...before.columns[0], defaultValue: "that's" }]
    });
    expect(await storedDefault()).toBe("'that''s'::text");
  });

  describe('a type PostgreSQL does not convert to by itself', () => {
    const toInteger = (def: TableDefinition): TableDefinition => ({
      ...def,
      columns: def.columns.map(c => ({ ...c, type: 'INTEGER' }))
    });

    it('converts text to integer, its default included', async () => {
      await admin.query(`
        CREATE TABLE "${TABLE}" (t text DEFAULT '7');
        INSERT INTO "${TABLE}" VALUES ('12'), ('34')`);
      const before = await loaded();
      await adapter.editTable(database, TABLE, {
        ...toInteger(before),
        columns: [{ ...before.columns[0], type: 'INTEGER', defaultValue: '7' }]
      });
      await admin.query(`INSERT INTO "${TABLE}" DEFAULT VALUES`);
      const res = await admin.query<{ t: number }>(`SELECT t FROM "${TABLE}" ORDER BY t`);
      expect(res.rows).toEqual([{ t: 7 }, { t: 12 }, { t: 34 }]);
    });

    it('leaves the table as it was when a value does not convert', async () => {
      await admin.query(`
        CREATE TABLE "${TABLE}" (t text);
        INSERT INTO "${TABLE}" VALUES ('12'), ('twelve')`);
      const before = await loaded();
      await expect(adapter.editTable(database, TABLE, toInteger(before))).rejects.toThrow(
        /invalid input syntax for type integer: "twelve"/
      );
      expect(await loaded()).toEqual(before);
    });

    it('still refuses a value that is too long for a shorter text type', async () => {
      await admin.query(`
        CREATE TABLE "${TABLE}" (t text);
        INSERT INTO "${TABLE}" VALUES ('a long value')`);
      const before = await loaded();
      await expect(
        adapter.editTable(database, TABLE, {
          ...before,
          columns: [{ ...before.columns[0], type: 'VARCHAR', length: '3' }]
        })
      ).rejects.toThrow(/value too long/);
    });
  });
});
