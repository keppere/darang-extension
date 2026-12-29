import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ViewDefinition, TriggerDefinition } from '@shared/types/query.types';

/** A pool stand-in that only ends; one assertion turns it into the `Pool` the adapter keeps. */
function asPool(fake: { end: (...args: never[]) => unknown }): Pool {
  return fake as Pool;
}

/** The arguments of a statement run on the admin database, outside any transaction. */
function adminCall(sql: string, params: unknown[], database: string) {
  return [
    sql,
    params,
    database,
    undefined,
    undefined,
    undefined,
    undefined,
    { background: true }
  ] as const;
}

describe('PostgreSQLAdapter Schema CRUD (Views, Triggers)', () => {
  let adapter: PostgreSQLAdapter;
  let querySpy: MockInstance<PostgreSQLAdapter['query']>;

  beforeEach(() => {
    adapter = new PostgreSQLAdapter();
    querySpy = vi.spyOn(adapter, 'query');
  });

  function fakeQueryResult(rows: Record<string, unknown>[]) {
    return { rows, fields: [], executionTimeMs: 0, sql: '' };
  }

  it('gives a size only to what stores rows (B-01)', async () => {
    const row = (name: string, type: string, sizebytes: string | null) => ({
      ...{ name, type, sizebytes, rowcount: sizebytes === null ? null : '3' },
      ...{ comment: null, is_partitioned: false, partition_parent: null }
    });
    querySpy.mockResolvedValueOnce(
      fakeQueryResult([
        row('orders', 'table', '8192'),
        row('new_table', 'table', '0'),
        row('big_orders', 'view', null)
      ])
    );
    const tables = await adapter.getTables('shop', 'app');
    expect(tables.map(t => [t.name, t.size, t.rowCount])).toEqual([
      ['orders', '8 KiB', 3],
      ['new_table', '0 B', 3],
      ['big_orders', undefined, undefined]
    ]);
    expect(querySpy.mock.calls[0][0]).toMatch(
      /CASE WHEN c\.relkind IN \('r', 'm'\) THEN pg_total_relation_size\(c\.oid\) END AS sizebytes/
    );
  });

  // ── 1. Views ───────────────────────────────────────────────────────────────

  describe('View Operations', () => {
    it('getView reads the definition via pg_get_viewdef and strips the terminator', async () => {
      const fakeViewDef = {
        view_definition: 'SELECT users.id,\n    users.username\n   FROM public.users;'
      };
      querySpy.mockResolvedValueOnce(fakeQueryResult([fakeViewDef]));

      const view = await adapter.getView('darang_test_db', 'my_view');

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('pg_catalog.pg_get_viewdef(c.oid'),
        ['public', 'my_view'],
        'darang_test_db'
      );
      expect(view.name).toBe('my_view');
      expect(view.body).toBe('SELECT users.id,\n    users.username\n   FROM public.users');
    });

    it('createOrReplaceView executes the correct SQL', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      const definition: ViewDefinition = {
        name: 'my_view',
        body: 'SELECT * FROM public.users'
      };

      await adapter.createOrReplaceView('darang_test_db', definition);

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR REPLACE VIEW "public"."my_view" AS SELECT * FROM public.users',
        [],
        'darang_test_db'
      );
    });

    it('getView reads the WITH CHECK OPTION setting from reloptions', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ view_definition: 'SELECT 1;', check_option: 'CASCADED' }])
      );

      const view = await adapter.getView('db', 'v');

      expect(querySpy.mock.calls[0][0]).toContain('check_option');
      expect(view.checkOption).toBe('CASCADED');
    });

    it('createOrReplaceView appends WITH <opt> CHECK OPTION', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.createOrReplaceView('db', {
        name: 'v',
        body: 'SELECT * FROM t WHERE active',
        checkOption: 'LOCAL'
      });

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR REPLACE VIEW "public"."v" AS SELECT * FROM t WHERE active WITH LOCAL CHECK OPTION',
        [],
        'db'
      );
    });

    it('dropView executes DROP VIEW IF EXISTS with correct schema', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropView('darang_test_db', 'my_view');

      expect(querySpy).toHaveBeenCalledWith(
        'DROP VIEW IF EXISTS "public"."my_view"',
        [],
        'darang_test_db'
      );
    });

    it('escapes an embedded quote in the schema name (SQL-injection guard, issue #52)', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      // A schema a lower-privileged user could create in a shared cluster:
      //   CREATE SCHEMA "evil""; DROP TABLE secrets --"
      await adapter.dropView('db', 'v', 'evil"; DROP TABLE secrets --');

      expect(querySpy).toHaveBeenCalledWith(
        'DROP VIEW IF EXISTS "evil""; DROP TABLE secrets --"."v"',
        [],
        'db'
      );
    });
  });

  // ── 1b. Columns ────────────────────────────────────────────────────────────

  describe('getColumns', () => {
    it('reports an identity column via attidentity, not as a plain auto-increment default', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '160004' }])); // version probe
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'id',
            type: 'integer',
            nullable: false,
            defaultValue: null,
            comment: null,
            attidentity: 'a',
            attgenerated: '',
            isPrimaryKey: true,
            isUnique: false,
            isAutoIncrement: true
          }
        ])
      );

      const cols = await adapter.getColumns('db', 'customers');

      expect(cols[0].identity).toBe('ALWAYS');
      expect(cols[0].isAutoIncrement).toBe(true);
      expect(cols[0].isGenerated).toBeUndefined();
    });

    it('surfaces a generated column as isGenerated + generationExpression, clearing the default', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '160004' }]));
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'region_code',
            type: 'text',
            nullable: true,
            defaultValue: "upper(COALESCE((metadata ->> 'region'::text), '??'::text))",
            comment: null,
            attidentity: '',
            attgenerated: 's',
            isPrimaryKey: false,
            isUnique: false,
            isAutoIncrement: false
          }
        ])
      );

      const cols = await adapter.getColumns('db', 'customers');

      expect(cols[0].isGenerated).toBe(true);
      expect(cols[0].generationType).toBe('STORED');
      expect(cols[0].generationExpression).toContain('upper(');
      expect(cols[0].defaultValue).toBeUndefined();
    });

    it('omits attgenerated / attidentity from the query against a pre-10 server', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '90605' }]));
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.getColumns('db', 't');

      const columnsSql = querySpy.mock.calls[1][0] as string;
      expect(columnsSql).not.toContain('a.attgenerated');
      expect(columnsSql).not.toContain('a.attidentity');
    });
  });

  // ── 1c. Indexes ────────────────────────────────────────────────────────────

  describe('getIndexes', () => {
    it('keeps expression columns and carries the partial-index predicate + DESC flags', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '160004' }])); // version probe
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            index_name: 'customers_email_lower_uq',
            non_unique: false,
            index_type: 'btree',
            pos: 1,
            is_expression: true,
            column_name: 'lower(email)',
            descending: false,
            predicate: null
          },
          {
            index_name: 'orders_open',
            non_unique: true,
            index_type: 'btree',
            pos: 1,
            is_expression: false,
            column_name: 'status',
            descending: true,
            predicate: "status = ANY (ARRAY['open'::text, 'processing'::text])"
          }
        ])
      );

      const idxs = await adapter.getIndexes('db', 'customers');

      const exprIdx = idxs.find(i => i.name === 'customers_email_lower_uq')!;
      expect(exprIdx.columns).toEqual(['lower(email)']);
      expect(exprIdx.expressions).toEqual([true]);
      expect(exprIdx.unique).toBe(true);

      const partial = idxs.find(i => i.name === 'orders_open')!;
      expect(partial.predicate).toContain('status');
      expect(partial.descending).toEqual([true]);
    });

    it('normalises an all-ascending / all-column index to undefined flag arrays', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '160004' }]));
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            index_name: 'plain_btree',
            non_unique: true,
            index_type: 'btree',
            pos: 1,
            is_expression: false,
            column_name: 'name',
            descending: false,
            predicate: null
          }
        ])
      );

      const idxs = await adapter.getIndexes('db', 't');

      expect(idxs[0].expressions).toBeUndefined();
      expect(idxs[0].descending).toBeUndefined();
      expect(idxs[0].predicate).toBeUndefined();
    });

    it('drops the indnkeyatts filter against a pre-11 server', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ num: '100012' }]));
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.getIndexes('db', 't');

      const indexSql = querySpy.mock.calls[1][0] as string;
      expect(indexSql).not.toContain('indnkeyatts');
    });
  });

  // ── 2. Triggers ────────────────────────────────────────────────────────────

  describe('Enum type escaping (issue #52)', () => {
    it('createEnumType doubles quotes in the schema identifier and single-quotes in the labels', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.createEnumType('db', 'mood', ["O'Reilly", 'calm'], 'we"ird');

      expect(querySpy).toHaveBeenCalledWith(
        `CREATE TYPE "we""ird"."mood" AS ENUM ('O''Reilly', 'calm')`,
        [],
        'db'
      );
    });

    it('addEnumValue escapes both the schema identifier and the label literal', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.addEnumValue('db', 'mood', "spooky'; DROP TABLE t --", 'public');

      expect(querySpy).toHaveBeenCalledWith(
        `ALTER TYPE "public"."mood" ADD VALUE 'spooky''; DROP TABLE t --'`,
        [],
        'db'
      );
    });
  });

  describe('Trigger Operations', () => {
    it('getTriggers queries system catalogs and maps results', async () => {
      const fakeTriggers = [
        {
          name: 'trg_audit_users',
          tgtype: 21, // 16 (UPDATE) + 4 (INSERT) + 1 (ROW) = 21
          table: 'users'
        }
      ];
      querySpy.mockResolvedValueOnce(fakeQueryResult(fakeTriggers));

      const triggers = await adapter.getTriggers('darang_test_db');

      expect(querySpy).toHaveBeenCalled();
      expect(triggers.length).toBe(1);
      expect(triggers[0]).toEqual({
        name: 'trg_audit_users',
        event: 'INSERT OR UPDATE',
        timing: 'AFTER',
        table: 'users'
      });
    });

    it('getTrigger correctly queries trigger definition and maps structure', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'trg_audit_users',
            tgtype: 5, // 4 (INSERT) + 1 (ROW) = 5
            table: 'users',
            definition:
              'CREATE TRIGGER trg_audit_users AFTER INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION public.log_changes()'
          }
        ])
      );

      const trigger = await adapter.getTrigger('darang_test_db', 'trg_audit_users');

      expect(trigger.name).toBe('trg_audit_users');
      expect(trigger.timing).toBe('AFTER');
      expect(trigger.event).toBe('INSERT');
      expect(trigger.table).toBe('users');
      expect(trigger.body).toBe('EXECUTE FUNCTION public.log_changes()');
    });

    it('getTrigger returns the UPDATE OF column list from pg_trigger.tgattr', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'trg_orders_au',
            tgtype: 17, // 16 (UPDATE) + 1 (ROW)
            table: 'orders',
            definition:
              'CREATE TRIGGER trg_orders_au AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.on_status()',
            update_of_columns: ['status']
          }
        ])
      );

      const trigger = await adapter.getTrigger('db', 'trg_orders_au');

      expect(querySpy.mock.calls[0][0]).toContain('tgattr');
      expect((trigger as { updateOfColumns?: string[] }).updateOfColumns).toEqual(['status']);
    });

    it('createTrigger folds updateOfColumns into the UPDATE event', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([{ table: 'orders' }]))
        .mockResolvedValueOnce(fakeQueryResult([]))
        .mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.createTrigger('db', {
        name: 'trg_orders_au',
        table: 'orders',
        event: 'UPDATE',
        timing: 'AFTER',
        body: 'EXECUTE FUNCTION public.on_status()',
        updateOfColumns: ['status', 'total']
      } as TriggerDefinition);

      expect(querySpy).toHaveBeenNthCalledWith(
        3,
        'CREATE TRIGGER "trg_orders_au" AFTER UPDATE OF "status", "total" ON "public"."orders" FOR EACH ROW EXECUTE FUNCTION public.on_status()',
        [],
        'db'
      );
    });

    it('createTrigger drops existing trigger and runs CREATE TRIGGER', async () => {
      // Mock findTableSql in dropTrigger and execution calls
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([{ table: 'users' }])) // findTableSql in dropTrigger
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TRIGGER query
        .mockResolvedValueOnce(fakeQueryResult([])); // CREATE TRIGGER query

      const definition: TriggerDefinition = {
        name: 'trg_audit_users',
        table: 'users',
        event: 'INSERT',
        timing: 'AFTER',
        body: 'EXECUTE FUNCTION public.log_changes()'
      };

      await adapter.createTrigger('darang_test_db', definition);

      // Verify drop trigger attempt
      expect(querySpy).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        ['public', 'trg_audit_users', null],
        'darang_test_db'
      );
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        'DROP TRIGGER IF EXISTS "trg_audit_users" ON "public"."users"',
        [],
        'darang_test_db'
      );
      // Verify create trigger execution
      expect(querySpy).toHaveBeenNthCalledWith(
        3,
        'CREATE TRIGGER "trg_audit_users" AFTER INSERT ON "public"."users" FOR EACH ROW EXECUTE FUNCTION public.log_changes()',
        [],
        'darang_test_db'
      );
    });

    it('dropTrigger executes DROP TRIGGER IF EXISTS ON target table', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([{ table: 'users' }])) // findTableSql OID lookup
        .mockResolvedValueOnce(fakeQueryResult([])); // DROP TRIGGER query

      await adapter.dropTrigger('darang_test_db', 'trg_audit_users');

      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        'DROP TRIGGER IF EXISTS "trg_audit_users" ON "public"."users"',
        [],
        'darang_test_db'
      );
    });

    it('updateTrigger executes DROP and CREATE inside transaction and commits', async () => {
      const beginSpy = vi.spyOn(adapter, 'beginTransaction').mockResolvedValue(undefined);
      const commitSpy = vi.spyOn(adapter, 'commit').mockResolvedValue(undefined);
      const rollbackSpy = vi.spyOn(adapter, 'rollback').mockResolvedValue(undefined);

      querySpy
        .mockResolvedValueOnce(fakeQueryResult([{ table: 'users' }])) // findTableSql in dropTrigger
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TRIGGER query
        .mockResolvedValueOnce(fakeQueryResult([])); // CREATE TRIGGER query

      const definition: TriggerDefinition = {
        name: 'trg_audit_users_new',
        table: 'users',
        event: 'INSERT',
        timing: 'AFTER',
        body: 'EXECUTE FUNCTION public.log_changes()'
      };

      await adapter.updateTrigger('darang_test_db', 'trg_audit_users', definition);

      expect(beginSpy).toHaveBeenCalled();
      expect(querySpy).toHaveBeenCalledWith(
        expect.any(String),
        ['public', 'trg_audit_users', null],
        'darang_test_db'
      );
      expect(querySpy).toHaveBeenCalledWith(
        'DROP TRIGGER IF EXISTS "trg_audit_users" ON "public"."users"',
        [],
        'darang_test_db'
      );
      expect(querySpy).toHaveBeenCalledWith(
        'CREATE TRIGGER "trg_audit_users_new" AFTER INSERT ON "public"."users" FOR EACH ROW EXECUTE FUNCTION public.log_changes()',
        [],
        'darang_test_db'
      );
      expect(commitSpy).toHaveBeenCalled();
      expect(rollbackSpy).not.toHaveBeenCalled();
    });

    it('updateTrigger executes ROLLBACK on query failure', async () => {
      const beginSpy = vi.spyOn(adapter, 'beginTransaction').mockResolvedValue(undefined);
      const commitSpy = vi.spyOn(adapter, 'commit').mockResolvedValue(undefined);
      const rollbackSpy = vi.spyOn(adapter, 'rollback').mockResolvedValue(undefined);

      querySpy
        .mockResolvedValueOnce(fakeQueryResult([{ table: 'users' }])) // findTableSql in dropTrigger
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TRIGGER query
        .mockRejectedValueOnce(new Error('Syntax error near EXECUTE')); // CREATE TRIGGER query fails

      const definition: TriggerDefinition = {
        name: 'trg_audit_users_new',
        table: 'users',
        event: 'INSERT',
        timing: 'AFTER',
        body: 'EXECUTE FUNCTION public.log_changes()'
      };

      await expect(
        adapter.updateTrigger('darang_test_db', 'trg_audit_users', definition)
      ).rejects.toThrow('Syntax error near EXECUTE');

      expect(beginSpy).toHaveBeenCalled();
      expect(commitSpy).not.toHaveBeenCalled();
      expect(rollbackSpy).toHaveBeenCalled();
    });
  });

  // ── 3. Schemata, Functions, Sequences ──────────────────────────────────────

  describe('Schema, Function, and Sequence Operations', () => {
    it('getSchemas queries information_schema.schemata and excludes system schemas by default', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ schema_name: 'public' }, { schema_name: 'test_schema' }])
      );

      const schemas = await adapter.getSchemas('darang_test_db');

      const sql = querySpy.mock.calls[0][0] as string;
      expect(sql).toContain('FROM information_schema.schemata');
      expect(sql).toContain("NOT LIKE 'pg_%'");
      expect(sql).toContain("!= 'information_schema'");
      expect(schemas).toEqual(['public', 'test_schema']);
    });

    it('getSchemas omits the system-schema filter when includeSystemSchemas is true', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          { schema_name: 'information_schema' },
          { schema_name: 'pg_catalog' },
          { schema_name: 'public' }
        ])
      );

      const schemas = await adapter.getSchemas('darang_test_db', true);

      const sql = querySpy.mock.calls[0][0] as string;
      expect(sql).toContain('FROM information_schema.schemata');
      expect(sql).not.toContain('NOT LIKE');
      expect(schemas).toEqual(['information_schema', 'pg_catalog', 'public']);
    });

    it('getFunctions queries pg_catalog.pg_proc', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'my_func',
            language: 'plpgsql',
            return_type: 'integer',
            arg_types: 'a integer, b integer',
            definition: 'CREATE OR REPLACE FUNCTION my_func...'
          }
        ])
      );

      const functions = await adapter.getFunctions('darang_test_db', 'public');

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('FROM pg_catalog.pg_proc'),
        ['public'],
        'darang_test_db'
      );
      expect(functions.length).toBe(1);
      expect(functions[0]).toEqual({
        name: 'my_func',
        language: 'plpgsql',
        returnType: 'integer',
        argTypes: 'a integer, b integer',
        definition: 'CREATE OR REPLACE FUNCTION my_func...'
      });
    });

    it('getFunctions excludes extension-owned functions (P17)', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      await adapter.getFunctions('db', 'public');
      const sql = querySpy.mock.calls[0][0] as string;
      expect(sql).toContain('pg_catalog.pg_depend');
      expect(sql).toContain("d.deptype = 'e'");
    });

    it('getProcedures also excludes extension-owned routines (P17)', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      await adapter.getProcedures('db', 'public');
      const sql = querySpy.mock.calls[0][0] as string;
      expect(sql).toContain('pg_catalog.pg_depend');
      expect(sql).toContain("d.deptype = 'e'");
    });

    it('getSequences queries information_schema.sequences', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'my_seq',
            data_type: 'bigint'
          }
        ])
      );

      const sequences = await adapter.getSequences('darang_test_db', 'public');

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('FROM information_schema.sequences'),
        ['public'],
        'darang_test_db'
      );
      expect(sequences.length).toBe(1);
      expect(sequences[0]).toEqual({
        name: 'my_seq',
        dataType: 'bigint'
      });
    });
  });

  // ── 4. Database Lifecycle ──────────────────────────────────────────────────

  describe('Database Lifecycle Operations', () => {
    it('createDatabase executes CREATE DATABASE and adds to physicalDatabases', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.createDatabase('new_db', 'en_US.utf8');

      expect(querySpy).toHaveBeenCalledWith('CREATE DATABASE "new_db" COLLATE "en_US.utf8"');
      expect(adapter.physicalDatabases.has('new_db')).toBe(true);
    });

    it('dropDatabase closes active pool, terminates backend connections, and drops database using administrative database context', async () => {
      const mockPool = {
        end: vi.fn().mockResolvedValue(undefined)
      };
      adapter.pools.set('mydb', asPool(mockPool));
      adapter.physicalDatabases.add('mydb');
      adapter.physicalDatabases.add('postgres');
      adapter.currentDatabase = 'mydb';

      // We need to mock query execution
      querySpy.mockResolvedValue(fakeQueryResult([]));

      await adapter.dropDatabase('mydb');

      // Verify target pool ended and deleted
      expect(mockPool.end).toHaveBeenCalled();
      expect(adapter.pools.has('mydb')).toBe(false);

      // Verify currentDatabase switched to fallback administrative DB
      expect(adapter.currentDatabase).toBe('postgres');

      // Verify pg_terminate_backend query was executed with postgres context
      expect(querySpy).toHaveBeenCalledWith(
        ...adminCall(expect.stringContaining('pg_terminate_backend'), ['mydb'], 'postgres')
      );

      // Verify DROP DATABASE was executed with postgres context
      expect(querySpy).toHaveBeenCalledWith(...adminCall('DROP DATABASE "mydb"', [], 'postgres'));

      // Verify physical databases deleted target
      expect(adapter.physicalDatabases.has('mydb')).toBe(false);
    });

    describe('dropDatabase while Darang itself is using the database', () => {
      /** A pool of one connection, checked out until `release` is called. */
      function openBusyPool() {
        const pool = {
          totalCount: 1,
          idleCount: 0,
          waitingCount: 0,
          // As the real pool: `end` waits for the clients that are checked out.
          end: vi.fn(() =>
            pool.idleCount === pool.totalCount ? Promise.resolve() : new Promise<void>(() => {})
          )
        };
        adapter.pools.set('mydb', asPool(pool));
        adapter.physicalDatabases = new Set(['mydb', 'postgres']);
        adapter.currentDatabase = 'mydb';
        querySpy.mockResolvedValue(fakeQueryResult([]));
        return { pool, release: () => (pool.idleCount = 1) };
      }

      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('gives up when its own query does not finish, ends nobody, and keeps the pool', async () => {
        const { pool } = openBusyPool();
        const failure = vi.fn();

        void adapter.dropDatabase('mydb').catch(failure);
        await vi.advanceTimersByTimeAsync(30_000);

        expect(failure).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringMatching(/^Cannot drop "mydb": Darang is still running a query/)
          })
        );
        expect(querySpy).not.toHaveBeenCalled();
        expect(pool.end).not.toHaveBeenCalled();
        expect(adapter.pools.has('mydb')).toBe(true);
        expect(adapter.currentDatabase).toBe('mydb');
      });

      it('drops the database when its own query finishes in time', async () => {
        const { release } = openBusyPool();
        setTimeout(release, 1_000);

        const drop = adapter.dropDatabase('mydb');
        await vi.advanceTimersByTimeAsync(30_000);
        await drop;

        expect(querySpy).toHaveBeenLastCalledWith(
          ...adminCall('DROP DATABASE "mydb"', [], 'postgres')
        );
        expect(adapter.pools.has('mydb')).toBe(false);
      });

      it('refuses at once while a transaction is open, which would receive the DROP', async () => {
        openBusyPool();
        adapter.activeTransaction = {} as PoolClient;

        await expect(adapter.dropDatabase('mydb')).rejects.toThrow(
          /^Cannot drop "mydb": a transaction is open/
        );
        expect(querySpy).not.toHaveBeenCalled();
      });

      it('holds calls for the database until the drop is over, then refuses them', async () => {
        const { release } = openBusyPool();
        release();
        let answer: () => void = () => {};
        querySpy.mockImplementation(
          () => new Promise(resolve => (answer = () => resolve(fakeQueryResult([]))))
        );
        const drop = adapter.dropDatabase('mydb');
        await vi.waitFor(() => expect(querySpy).toHaveBeenCalledTimes(1));
        const held = vi.fn();
        // Without the refusal the router would send it to the current database, a different one.
        const refused = expect(
          adapter.databaseAfterChange('mydb::public').finally(held)
        ).rejects.toThrow(/^database "mydb" does not exist/);
        const unnamed = adapter.databaseAfterChange(undefined).finally(held);

        answer(); // pg_terminate_backend
        await vi.waitFor(() => expect(querySpy).toHaveBeenCalledTimes(2));
        expect(held).not.toHaveBeenCalled();
        answer(); // DROP DATABASE
        await Promise.all([drop, refused]);

        expect(await unnamed).toBeUndefined();
        expect(adapter.currentDatabase).toBe('postgres');
      });

      it('refuses to drop the only database it knows, instead of waiting for itself', async () => {
        const { release } = openBusyPool();
        release();
        adapter.physicalDatabases = new Set(['postgres']);
        adapter.currentDatabase = 'postgres';

        await expect(adapter.dropDatabase('postgres')).rejects.toThrow(
          /^Cannot drop "postgres": there is no other database/
        );
        expect(adapter.exclusiveChange).toBeUndefined();
      });

      it('holds a call again when a queued drop is for the new name of its database', async () => {
        const { release } = openBusyPool();
        release();
        const connect = vi.spyOn(adapter, 'getPoolForDatabase');
        querySpy.mockRestore();
        const { query } = adapter;
        vi.spyOn(adapter, 'query').mockImplementation((sql, ...rest) =>
          sql.includes('late')
            ? query.call(adapter, sql, ...rest)
            : Promise.resolve(fakeQueryResult([]))
        );

        const changes = [adapter.editDatabase('mydb', 'renamed'), adapter.dropDatabase('renamed')];
        const late = expect(adapter.query('SELECT 1 AS late', [], 'mydb')).rejects.toThrow(
          /^database "renamed" does not exist/
        );
        await Promise.all([...changes, late]);

        expect(connect).not.toHaveBeenCalled();
      });

      it('sends held calls on, and stays on the database, when the server refuses the drop', async () => {
        const { release } = openBusyPool();
        release();
        querySpy.mockImplementation(async sql => {
          if (sql.startsWith('DROP')) throw new Error('must be owner of database mydb');
          return fakeQueryResult([]);
        });

        const drop = expect(adapter.dropDatabase('mydb')).rejects.toThrow(/must be owner/);
        const held = adapter.databaseAfterChange('mydb::public');
        await drop;

        expect(await held).toBe('mydb::public');
        expect(adapter.currentDatabase).toBe('mydb');
        expect(adapter.physicalDatabases.has('mydb')).toBe(true);
      });
    });

    describe('editDatabase', () => {
      const RENAME = 'ALTER DATABASE "old_db" RENAME TO "new_db"';
      let end: ReturnType<typeof vi.fn<() => Promise<void>>>;

      function openOldDb(configured: string) {
        adapter.config = {
          id: 'c',
          name: 'c',
          dialect: 'postgresql',
          host: 'localhost',
          port: 5432,
          user: 'postgres',
          database: configured
        };
        end = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
        adapter.pools.set('old_db', asPool({ end }));
        adapter.physicalDatabases = new Set(['old_db', 'postgres', configured]);
        adapter.currentDatabase = 'old_db';
        querySpy.mockImplementation(async (_sql, _params, database) => {
          // As the real `query` does: it follows the database it is asked for.
          if (database) adapter.currentDatabase = database;
          return fakeQueryResult([]);
        });
      }

      it('renames the open database from another one, with its pool closed first', async () => {
        openOldDb('old_db');
        querySpy.mockImplementation(async () => {
          expect(end).toHaveBeenCalledTimes(1);
          expect(adapter.pools.has('old_db')).toBe(false);
          expect(adapter.currentDatabase).toBe('postgres');
          return fakeQueryResult([]);
        });

        await adapter.editDatabase('old_db', 'new_db');

        expect(querySpy.mock.calls).toEqual([adminCall(RENAME, [], 'postgres')]);
        expect(adapter.physicalDatabases.has('old_db')).toBe(false);
        expect(adapter.physicalDatabases.has('new_db')).toBe(true);
      });

      it('points the current and the configured database at the new name', async () => {
        openOldDb('old_db');

        await adapter.editDatabase('old_db', 'new_db');

        expect(adapter.currentDatabase).toBe('new_db');
        expect(adapter.config?.database).toBe('new_db');
      });

      it('leaves a current and a configured database that are not the renamed one alone', async () => {
        openOldDb('main_db');
        adapter.physicalDatabases.add('third_db');
        adapter.currentDatabase = 'third_db';

        await adapter.editDatabase('old_db', 'new_db');

        expect(querySpy).toHaveBeenCalledWith(...adminCall(RENAME, [], 'main_db'));
        expect(adapter.currentDatabase).toBe('third_db');
        expect(adapter.config?.database).toBe('main_db');
      });

      it('renames "postgres" itself from another database', async () => {
        openOldDb('postgres');

        await adapter.editDatabase('postgres', 'new_db');

        expect(querySpy).toHaveBeenCalledWith(
          ...adminCall('ALTER DATABASE "postgres" RENAME TO "new_db"', [], 'old_db')
        );
      });

      it('refuses to rename the only database it knows, instead of waiting for itself', async () => {
        openOldDb('postgres');
        adapter.physicalDatabases = new Set(['postgres']);
        adapter.currentDatabase = 'postgres';

        await expect(adapter.editDatabase('postgres', 'new_db')).rejects.toThrow(
          /^Cannot rename "postgres": there is no other database/
        );
        expect(querySpy).not.toHaveBeenCalled();
        expect(adapter.exclusiveChange).toBeUndefined();
      });

      it('says that other sessions are in the way, never ends them, and keeps the old name', async () => {
        openOldDb('old_db');
        querySpy.mockRejectedValue(
          Object.assign(new Error('database "old_db" is being accessed by other users'), {
            code: '55006'
          })
        );

        await expect(adapter.editDatabase('old_db', 'new_db')).rejects.toMatchObject({
          code: '55006',
          message: expect.stringMatching(
            /other sessions are connected to it[^]*is being accessed by other users/
          )
        });

        expect(querySpy.mock.calls.map(call => call[0])).toEqual([RENAME]);
        expect(adapter.currentDatabase).toBe('old_db');
        expect(adapter.config?.database).toBe('old_db');
        expect(adapter.physicalDatabases.has('old_db')).toBe(true);
        expect(adapter.physicalDatabases.has('new_db')).toBe(false);
      });

      it('gives up when a query of its own keeps the database busy, and leaves that pool alone', async () => {
        openOldDb('old_db');
        const busyPool = Object.assign(asPool({ end }), {
          totalCount: 1,
          idleCount: 0,
          waitingCount: 0
        });
        adapter.pools.set('old_db', busyPool);
        vi.useFakeTimers();
        try {
          const rename = expect(adapter.editDatabase('old_db', 'new_db')).rejects.toThrow(
            /still running a query or a transaction/
          );
          await vi.runAllTimersAsync();
          await rename;
        } finally {
          vi.useRealTimers();
        }
        expect(querySpy).not.toHaveBeenCalled();
        expect(end).not.toHaveBeenCalled();
        expect(adapter.pools.get('old_db')).toBe(busyPool);
        expect(adapter.currentDatabase).toBe('old_db');
      });

      it.each([
        ['succeeds', 'new_db'],
        ['fails', 'old_db']
      ])(
        'holds calls for the database until a rename is over, then sends them to its name when it %s',
        async (outcome, nameAfter) => {
          openOldDb('old_db');
          let answer: () => void = () => {};
          querySpy.mockImplementation(
            () =>
              new Promise((resolve, reject) => {
                answer = () =>
                  outcome === 'fails' ? reject(new Error('refused')) : resolve(fakeQueryResult([]));
              })
          );
          const rename = adapter.editDatabase('old_db', 'new_db').catch(() => undefined);
          await vi.waitFor(() => expect(querySpy).toHaveBeenCalled());

          const settled: (string | undefined)[] = [];
          const waiting = ['old_db', 'old_db::app', undefined].map(async database => {
            const target = await adapter.databaseAfterChange(database);
            settled.push(target ?? adapter.currentDatabase);
          });
          expect(await adapter.databaseAfterChange('postgres::public')).toBe('postgres::public');
          expect(settled).toEqual([]);

          answer();
          await Promise.all([rename, ...waiting]);
          expect(settled).toEqual([nameAfter, `${nameAfter}::app`, nameAfter]);
        }
      );
    });

    it('getPoolForDatabase registers an error listener on the created Pool', async () => {
      // Set config so ensurePool doesn't throw
      adapter.config = {
        id: 'c',
        name: 'c',
        dialect: 'postgresql',
        host: 'localhost',
        port: 5432,
        user: 'postgres',
        database: 'postgres'
      };
      adapter.password = 'password';

      const pool = adapter.getPoolForDatabase('postgres');
      expect(pool).toBeDefined();
      // A pool is an EventEmitter. Let's verify it has at least one 'error' listener registered.
      expect(pool.listenerCount('error')).toBeGreaterThanOrEqual(1);

      // Clean up the created pool to prevent background handles leaking in tests
      await pool.end();
    });
  });
});
