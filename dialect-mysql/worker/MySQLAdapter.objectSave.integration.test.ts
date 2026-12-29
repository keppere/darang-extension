// After a refused save the server is as it was; after a good one only what the user changed is different. Run on every server.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { EventDefinition, TriggerDefinition } from '@shared/types/query.types';
import { MySQLAdapter } from './MySQLAdapter';

const testUrl = process.env.MYSQL_TEST_URL;
const DB = 'uat617_fixa_save';
const USER = `uat617_fixa_${randomBytes(3).toString('hex')}`;
const ROLE = `${USER}_r`;
const PASSWORD = `Aa1!${randomBytes(12).toString('hex')}`;

describe.skipIf(!testUrl)('saving objects (live)', { timeout: 60_000 }, () => {
  let adapter: MySQLAdapter;

  const connect = async (user?: string, password?: string) => {
    const url = new URL(testUrl!);
    const created = new MySQLAdapter();
    await created.connect(
      {
        id: 'save-live',
        name: 'save-live',
        dialect: 'mysql',
        host: url.hostname,
        port: Number(url.port),
        user: user ?? url.username
      } as ConnectionConfig,
      password ?? decodeURIComponent(url.password)
    );
    return created;
  };

  const run = (...statements: string[]) => adapter.runOnOwnConnection(statements, DB);
  const rows = async <T = Record<string, unknown>>(sql: string) =>
    (await adapter.query<T>(sql, [], DB)).rows;

  /** Everything the server knows of the objects of the database, except when they were made. */
  const snapshot = async () => ({
    triggers: await rows(
      `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER, ACTION_STATEMENT, SQL_MODE, DEFINER,
              CHARACTER_SET_CLIENT, COLLATION_CONNECTION FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${DB}'
       ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`
    ),
    routines: await rows(
      `SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION, SQL_MODE, DEFINER, ROUTINE_COMMENT, CHARACTER_SET_CLIENT,
              COLLATION_CONNECTION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${DB}' ORDER BY 2, 1`
    ),
    events: await rows(
      `SELECT EVENT_NAME, EVENT_DEFINITION, SQL_MODE, DEFINER, EVENT_COMMENT, TIME_ZONE, STATUS, INTERVAL_VALUE, INTERVAL_FIELD,
              CAST(STARTS AS CHAR) AS STARTS, CHARACTER_SET_CLIENT, COLLATION_CONNECTION
       FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '${DB}' ORDER BY 1`
    ),
    views: await rows(
      `SELECT TABLE_NAME, VIEW_DEFINITION, DEFINER, SECURITY_TYPE, CHECK_OPTION, CHARACTER_SET_CLIENT, COLLATION_CONNECTION
       FROM information_schema.VIEWS WHERE TABLE_SCHEMA = '${DB}' ORDER BY 1`
    ),
    grants: await grants(),
    log: await rows('SELECT m FROM lg ORDER BY m')
  });

  const grants = () =>
    rows<Record<string, string>>(
      `SELECT Host, User, Routine_name AS name, Routine_type AS kind, CAST(Proc_priv AS CHAR) AS privileges
       FROM mysql.procs_priv WHERE Db = '${DB}' ORDER BY 1, 2, 3, 4`
    );
  const viewGrants = (name: string) =>
    rows<Record<string, string>>(
      `SELECT Host, User, CAST(Table_priv AS CHAR) AS privileges, CAST(Column_priv AS CHAR) AS columnPrivileges
       FROM mysql.tables_priv WHERE Db = '${DB}' AND Table_name = '${name}' ORDER BY 1, 2`
    );

  const trigger = (name: string, value: number): TriggerDefinition => ({
    name,
    table: 't',
    timing: 'BEFORE',
    event: 'INSERT',
    body: `SET @x = ${value}`
  });
  const event = (name: string, body: string): EventDefinition => ({
    name,
    body,
    type: 'RECURRING',
    status: 'DISABLE',
    interval_value: '1',
    interval_field: 'DAY'
  });
  const fn = (name: string, value: number) =>
    `CREATE FUNCTION ${name}() RETURNS INT DETERMINISTIC RETURN ${value}`;

  const ODD = [
    "SET collation_connection = 'utf8mb4_bin'",
    "SET sql_mode = 'ANSI_QUOTES,STRICT_TRANS_TABLES'"
  ];

  beforeAll(async () => {
    adapter = await connect();
    await adapter.query(`CREATE USER '${USER}'@'localhost' IDENTIFIED BY '${PASSWORD}'`);
    await adapter.query(`CREATE USER '${USER}'@'%' IDENTIFIED BY '${PASSWORD}'`);
    await adapter.query(`CREATE ROLE ${ROLE}`);
  });

  afterAll(async () => {
    await dropDatabase();
    await adapter.query(`DROP USER IF EXISTS '${USER}'@'localhost', '${USER}'@'%'`);
    await adapter.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await adapter.disconnect();
  });

  /** The grants on a routine outlive its database, and go with the routine. */
  const dropDatabase = async () => {
    const routines = await adapter.query<{ sql: string }>(
      `SELECT CONCAT('DROP ', ROUTINE_TYPE, ' ${DB}.', ROUTINE_NAME) AS \`sql\`
       FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${DB}'`
    );
    for (const { sql } of routines.rows) await adapter.query(sql);
    await adapter.query(`DROP DATABASE IF EXISTS ${DB}`);
  };

  beforeEach(async () => {
    await dropDatabase();
    await adapter.query(`CREATE DATABASE ${DB}`);
    await run(
      'CREATE TABLE t (id INT PRIMARY KEY AUTO_INCREMENT, a INT)',
      'CREATE TABLE t2 LIKE t',
      'CREATE TABLE lg (m VARCHAR(50))'
    );
  });

  /** Refuses the first statement that makes the object under its own name, after the old one is dropped. */
  const failAtLastCreate = async (sql: RegExp, save: () => Promise<unknown>) => {
    const original = adapter.runOnOwnConnection.bind(adapter);
    let hasFailed = false;
    adapter.runOnOwnConnection = async (statements, database) => {
      const last = statements.at(-1) ?? '';
      if (!hasFailed && last.startsWith('CREATE') && sql.test(last)) {
        hasFailed = true;
        throw new Error('gone');
      }
      return original(statements, database);
    };
    try {
      await save();
    } finally {
      adapter.runOnOwnConnection = original;
    }
    expect(hasFailed).toBe(true);
  };

  describe('a new object', () => {
    it('is refused when its name is taken, and nothing changes', async () => {
      await run(
        'CREATE TRIGGER x AFTER DELETE ON t2 FOR EACH ROW SET @x = 1',
        fn('x', 1),
        'CREATE PROCEDURE x() SELECT 1',
        'CREATE EVENT x ON SCHEDULE EVERY 1 DAY DISABLE DO SET @x = 1',
        'CREATE VIEW x AS SELECT 1 AS n'
      );
      const before = await snapshot();
      await expect(adapter.createTrigger(DB, trigger('x', 2))).rejects.toThrow(/exists/);
      await expect(adapter.createOrReplaceFunction(DB, fn('x', 2))).rejects.toThrow(/exists/);
      await expect(
        adapter.createOrReplaceFunction(
          DB,
          fn('x', 2).replace('FUNCTION', 'FUNCTION IF NOT EXISTS')
        )
      ).rejects.toThrow(/exists/);
      await expect(
        adapter.createOrReplaceProcedure(DB, 'CREATE OR REPLACE PROCEDURE x() SELECT 2')
      ).rejects.toThrow(/exists/);
      await expect(adapter.createEvent(DB, event('x', 'SET @x = 2'))).rejects.toThrow(/exists/);
      await expect(
        adapter.createOrReplaceView(DB, { name: 'x', body: 'SELECT 2 AS n' })
      ).rejects.toThrow(/exists/);
      expect(await snapshot()).toEqual(before);
    });

    it('is refused when its statement makes no routine', async () => {
      const before = await snapshot();
      for (const sql of [
        "INSERT INTO lg VALUES ('ran')",
        'CREATE PROCEDURE p() SELECT 1',
        `INSERT INTO lg VALUES ('ran') /* */; ${fn('f', 1)}`
      ]) {
        await expect(adapter.createOrReplaceFunction(DB, sql)).rejects.toThrow(/CREATE FUNCTION/);
      }
      await expect(adapter.createOrReplaceProcedure(DB, fn('f', 1))).rejects.toThrow(
        /CREATE PROCEDURE/
      );
      expect(await snapshot()).toEqual(before);
    });

    it('can be saved again, also under another name', async () => {
      await adapter.createTrigger(DB, trigger('x', 1));
      await adapter.updateTrigger(DB, 'x', trigger('x', 2));
      await adapter.updateTrigger(DB, 'x', trigger('y', 3));
      await adapter.createOrReplaceFunction(DB, fn('x', 1));
      await adapter.createOrReplaceFunction(DB, fn('x', 2), undefined, 'x');
      await adapter.createOrReplaceFunction(DB, fn('y', 3), undefined, 'x');
      await adapter.createEvent(DB, event('x', 'SET @x = 1'));
      await adapter.createEvent(DB, event('x', 'SET @x = 2'), 'x');
      await adapter.createEvent(DB, event('y', 'SET @x = 3'), 'x');
      const view = (name: string, n: number) => ({ name, body: `SELECT ${n} AS n` });
      await adapter.createOrReplaceView(DB, view('x', 1));
      await adapter.createOrReplaceView(DB, view('x', 2), undefined, 'x');
      await adapter.createOrReplaceView(DB, view('y', 3), undefined, 'x');
      expect(await snapshot()).toMatchObject({
        triggers: [{ TRIGGER_NAME: 'y', ACTION_STATEMENT: 'SET @x = 3' }],
        routines: [{ ROUTINE_NAME: 'y', ROUTINE_DEFINITION: 'RETURN 3' }],
        events: [{ EVENT_NAME: 'y', EVENT_DEFINITION: 'SET @x = 3' }],
        views: [{ TABLE_NAME: 'y', VIEW_DEFINITION: expect.stringContaining('3') }]
      });
    });
  });

  describe('a routine', () => {
    const grantAll = async (kind: string, name: string) => {
      await run(
        `GRANT EXECUTE, ALTER ROUTINE ON ${kind} ${name} TO '${USER}'@'localhost' WITH GRANT OPTION`,
        `GRANT USAGE ON ${kind} ${name} TO '${USER}'@'%' WITH GRANT OPTION`,
        `GRANT EXECUTE ON ${kind} ${name} TO ${ROLE}`
      );
      if (adapter.isMariaDB) await run(`GRANT EXECUTE ON ${kind} ${name} TO PUBLIC`);
    };

    it.each(['FUNCTION', 'PROCEDURE'] as const)(
      'keeps its grants and settings when a %s is saved or renamed',
      async kind => {
        const save = (ddl: string, originalName?: string) =>
          kind === 'FUNCTION'
            ? adapter.createOrReplaceFunction(DB, ddl, undefined, originalName)
            : adapter.createOrReplaceProcedure(DB, ddl, undefined, originalName);
        const ddl = (name: string, value: number) =>
          kind === 'FUNCTION'
            ? `CREATE FUNCTION ${name}() RETURNS INT DETERMINISTIC COMMENT 'note' RETURN ${value}`
            : `CREATE PROCEDURE ${name}() COMMENT 'note' SELECT ${value}`;
        await run(...ODD, ddl('f', 1).replace('CREATE', "CREATE DEFINER='root'@'localhost'"));
        await run(ddl('taken', 9));
        await grantAll(kind, 'f');
        const before = await snapshot();

        expect(await save(ddl('f', 2), 'f')).toEqual({ warnings: [] });
        const saved = await snapshot();
        expect(saved.grants).toEqual(before.grants);
        expect(saved.routines).toEqual([
          {
            ...before.routines[0],
            ROUTINE_DEFINITION: kind === 'FUNCTION' ? 'RETURN 2' : 'SELECT 2'
          },
          before.routines[1]
        ]);

        await expect(save(ddl('taken', 3), 'f')).rejects.toThrow(/exists/);
        await expect(save(ddl('f', 3) + ' BROKEN BROKEN', 'f')).rejects.toThrow();
        await expect(save(ddl('g', 3) + ' BROKEN BROKEN', 'f')).rejects.toThrow();
        await expect(save('DROP TABLE lg', 'f')).rejects.toThrow(/CREATE/);
        expect(await snapshot()).toEqual(saved);

        expect(await save(ddl('g', 2), 'f')).toEqual({ warnings: [] });
        const renamed = await snapshot();
        expect(renamed.routines).toEqual([
          { ...saved.routines[0], ROUTINE_NAME: 'g' },
          saved.routines[1]
        ]);
        expect(renamed.grants).toEqual(saved.grants.map(grant => ({ ...grant, name: 'g' })));
      }
    );

    it('says so when the account may not read or give back the grants', async () => {
      const ddl = (name: string, value: number) =>
        `CREATE PROCEDURE ${name}() SELECT ${value} AS v`;
      await run(
        ddl('p', 1).replace('CREATE', `CREATE DEFINER='${USER}'@'%'`),
        `GRANT EXECUTE ON PROCEDURE p TO ${ROLE}`,
        `GRANT CREATE ROUTINE, ALTER ROUTINE ON ${DB}.* TO '${USER}'@'%'`
      );
      const ofRole = async () => (await grants()).filter(({ User }) => User === ROLE);
      const limited = await connect(USER, PASSWORD);
      try {
        const saved = await limited.createOrReplaceProcedure(DB, ddl('p', 2), undefined, 'p');
        if (adapter.isMariaDB) {
          expect(saved).toEqual({ warnings: [] });
          expect(await ofRole()).toMatchObject([{ name: 'p' }]);
        } else {
          expect(saved.warnings).toEqual([expect.stringMatching(/may not read the permissions/)]);
        }
        await run(
          `GRANT EXECUTE ON PROCEDURE p TO ${ROLE}`,
          `GRANT SELECT ON mysql.procs_priv TO '${USER}'@'%'`
        );
        const renamed = await limited.createOrReplaceProcedure(DB, ddl('q', 3), undefined, 'p');
        expect(renamed.warnings).toEqual([
          expect.stringContaining(`GRANT EXECUTE ON PROCEDURE \`${DB}\`.\`q\` TO \`${ROLE}\``)
        ]);
        expect((await snapshot()).routines).toMatchObject([{ ROUTINE_NAME: 'q' }]);
      } finally {
        await limited.disconnect();
      }
    });

    it('is not saved into another database than the one it is edited in', async () => {
      await run(fn('f', 1));
      const before = await snapshot();
      await expect(
        adapter.createOrReplaceFunction(DB, fn('mysql.f', 2), undefined, 'f')
      ).rejects.toThrow(/mysql/);
      expect(await snapshot()).toEqual(before);
    });

    it.each(['FUNCTION', 'PROCEDURE'] as const)(
      'keeps the backslashes in the comment of a %s made under NO_BACKSLASH_ESCAPES',
      async kind => {
        const head =
          kind === 'FUNCTION' ? 'FUNCTION f() RETURNS INT DETERMINISTIC' : 'PROCEDURE f()';
        const tail = kind === 'FUNCTION' ? "RETURN LENGTH('\\')" : "SELECT '\\'";
        await run(
          "SET sql_mode = 'NO_BACKSLASH_ESCAPES'",
          `CREATE ${head} COMMENT 'it''s C:\\dir\\' ${tail}`
        );
        const before = await snapshot();
        expect(before.routines).toMatchObject([{ ROUTINE_COMMENT: "it's C:\\dir\\" }]);
        const { definition } =
          kind === 'FUNCTION'
            ? await adapter.getFunction(DB, 'f')
            : await adapter.getProcedure(DB, 'f');
        const save = (ddl: string) =>
          kind === 'FUNCTION'
            ? adapter.createOrReplaceFunction(DB, ddl, undefined, 'f')
            : adapter.createOrReplaceProcedure(DB, ddl, undefined, 'f');
        await save(definition);
        expect(await snapshot()).toEqual(before);
        if (adapter.isMariaDB) return;

        await failAtLastCreate(/`f`\(\)/, () => expect(save(definition)).rejects.toThrow('gone'));
        expect(await snapshot()).toEqual(before);
      }
    );

    it('takes a name that differs only in case', async () => {
      await run(fn('calc', 1));
      await run(`GRANT EXECUTE ON FUNCTION calc TO ${ROLE}`);
      await adapter.createOrReplaceFunction(DB, fn('Calc', 1), undefined, 'calc');
      expect((await snapshot()).routines).toMatchObject([{ ROUTINE_NAME: 'Calc' }]);
      expect(await grants()).toMatchObject([{ User: ROLE, privileges: 'Execute' }]);
    });
  });

  describe('a trigger', () => {
    const order = async () =>
      (
        await rows<{ name: string }>(
          `SELECT CONCAT(TRIGGER_NAME, '=', ACTION_STATEMENT) AS name FROM information_schema.TRIGGERS
           WHERE TRIGGER_SCHEMA = '${DB}' ORDER BY EVENT_OBJECT_TABLE, ACTION_ORDER`
        )
      ).map(row => row.name.replace(/SET @x = /i, ''));

    beforeEach(async () => {
      for (const n of [1, 2, 3])
        await run(...ODD, `CREATE TRIGGER o${n} BEFORE INSERT ON t FOR EACH ROW SET @x = ${n}`);
    });

    it('keeps its place among the others', async () => {
      const save = async (name: string, change: Partial<TriggerDefinition>) =>
        adapter.updateTrigger(DB, name, { ...(await adapter.getTrigger(DB, name)), ...change });
      const before = await snapshot();
      for (const name of ['o1', 'o2', 'o3']) await save(name, {});
      expect(await snapshot()).toEqual(before);
      await save('o1', { body: 'SET @x = 10' });
      expect(await order()).toEqual(['o1=10', 'o2=2', 'o3=3']);
      await save('o2', { name: 'renamed' });
      expect(await order()).toEqual(['o1=10', 'renamed=2', 'o3=3']);
      await save('o1', { orderType: 'FOLLOWS', orderAnchor: 'o3' });
      expect(await order()).toEqual(['renamed=2', 'o3=3', 'o1=10']);
      await save('o3', { table: 't2' });
      expect(await order()).toEqual(['renamed=2', 'o1=10', 'o3=3']);
      await save('renamed', { timing: 'AFTER', event: 'DELETE' });
      expect(await adapter.getTrigger(DB, 'renamed')).toMatchObject({
        timing: 'AFTER',
        event: 'DELETE'
      });
    });

    it('is as it was after a refused save', async () => {
      const before = await snapshot();
      const o1 = await adapter.getTrigger(DB, 'o1');
      const refused: Partial<TriggerDefinition>[] = [
        { body: 'BROKEN' },
        { body: 'SET NEW.nope = 1' },
        { body: 'SET @x = 1; DELETE FROM t' },
        { table: 'nope' },
        { name: 'o2' },
        { orderType: 'PRECEDES', orderAnchor: 'nope' }
      ];
      for (const change of refused) {
        await expect(adapter.updateTrigger(DB, 'o1', { ...o1, ...change })).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      }
    });

    it('gets its place back when the save fails at the last step', async () => {
      if (adapter.isMariaDB) return;
      const before = await snapshot();
      const o1 = await adapter.getTrigger(DB, 'o1');
      await failAtLastCreate(/TRIGGER `[^`]+`\.`o1` .*@x = 7/, () =>
        expect(adapter.updateTrigger(DB, 'o1', { ...o1, body: 'SET @x = 7' })).rejects.toThrow(
          'gone'
        )
      );
      expect(await snapshot()).toEqual(before);
    });

    it('is not mixed up with one whose name differs only in case', async () => {
      const upper = 'CREATE TRIGGER O1 BEFORE INSERT ON t FOR EACH ROW SET @x = 11';
      const o1 = await adapter.getTrigger(DB, 'o1');
      if (adapter.isMariaDB) {
        await run("SET sql_mode = 'NO_ZERO_DATE'", upper);
        const before = await snapshot();
        const sent = vi.spyOn(adapter, 'query');
        await expect(adapter.updateTrigger(DB, 'o1', { ...o1, name: 'O1' })).rejects.toThrow(
          /exists/
        );
        expect(sent.mock.calls.filter(([sql]) => sql.startsWith('DROP'))).toEqual([]);
        sent.mockRestore();
        expect(await snapshot()).toEqual(before);
        await adapter.updateTrigger(DB, 'O1', await adapter.getTrigger(DB, 'O1'));
        expect(await snapshot()).toEqual(before);
      } else {
        await expect(run(upper)).rejects.toThrow(/exists/);
        await adapter.updateTrigger(DB, 'o1', { ...o1, name: 'O1' });
        expect(await order()).toEqual(['O1=1', 'o2=2', 'o3=3']);
      }
    });
  });

  it('an event takes its new name and body in one step', async () => {
    await run(
      ...ODD,
      "SET time_zone = '+03:00'",
      `CREATE DEFINER='root'@'localhost' EVENT e1 ON SCHEDULE EVERY 1 DAY STARTS '2030-01-01 03:15:42'
       ON COMPLETION PRESERVE DISABLE COMMENT 'note' DO SET @x = 1`
    );
    await run('CREATE EVENT taken ON SCHEDULE EVERY 1 DAY DISABLE DO SET @x = 9');
    const before = await snapshot();
    const loaded = await adapter.getEvent(DB, 'e1');
    const refused: Partial<EventDefinition>[] = [
      { name: 'e2', body: 'BROKEN' },
      { name: 'taken' },
      { body: 'SET @x = 2; DELETE FROM t' },
      { type: 'ONE TIME', execute_at: '2001-01-01 00:00:00', onCompletion: 'NOT PRESERVE' }
    ];
    for (const change of refused) {
      await expect(adapter.createEvent(DB, { ...loaded, ...change }, 'e1')).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
    }
    await adapter.createEvent(DB, { ...loaded, name: 'e2', body: 'SET @x = 2' }, 'e1');
    expect((await snapshot()).events).toEqual([
      { ...before.events[0], EVENT_NAME: 'e2', EVENT_DEFINITION: 'SET @x = 2' },
      before.events[1]
    ]);
    await adapter.createEvent(DB, { ...loaded, name: 'e2', comment: undefined }, 'e2');
    expect((await adapter.getEvent(DB, 'e2')).comment).toBeFalsy();

    await adapter.createEvent(DB, { ...loaded, name: 'E2', body: 'SET @x = 4' }, 'e2');
    expect((await snapshot()).events).toMatchObject([
      { EVENT_NAME: 'e2', EVENT_DEFINITION: 'SET @x = 4' },
      { EVENT_NAME: 'taken' }
    ]);
  });

  describe('a view', () => {
    beforeEach(async () => {
      await run(
        ODD[0],
        `CREATE DEFINER='root'@'localhost' SQL SECURITY INVOKER VIEW v AS SELECT 'a' = 'A' AS same, 1 AS n`
      );
    });

    it('is one statement: a second one refuses the save', async () => {
      const before = await snapshot();
      for (const originalName of [undefined, 'v']) {
        await expect(
          adapter.createOrReplaceView(
            DB,
            { name: 'v', body: "SELECT 1 AS x; INSERT INTO lg VALUES ('second')" },
            undefined,
            originalName
          )
        ).rejects.toThrow();
      }
      expect(await snapshot()).toEqual(before);
    });

    it('keeps its settings, and moves to a new name with its grants', async () => {
      await run(
        `GRANT SELECT, SHOW VIEW ON v TO '${USER}'@'localhost' WITH GRANT OPTION`,
        `GRANT SELECT (n), UPDATE (n, same) ON v TO ${ROLE}`
      );
      await run('CREATE VIEW taken AS SELECT 1 AS x');
      const before = await snapshot();
      const held = await viewGrants('v');
      const loaded = await adapter.getView(DB, 'v');
      await adapter.createOrReplaceView(DB, loaded, undefined, 'v');
      expect(await snapshot()).toEqual(before);
      expect(await rows('SELECT same FROM v')).toEqual([{ same: 0 }]);

      for (const change of [{ name: 'taken' }, { name: 't' }, { name: 'w', body: 'SELECT nope' }]) {
        await expect(
          adapter.createOrReplaceView(DB, { ...loaded, ...change }, undefined, 'v')
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      }

      const dropView = vi.spyOn(adapter, 'dropView').mockRejectedValueOnce(new Error('denied'));
      await expect(
        adapter.createOrReplaceView(DB, { ...loaded, name: 'w' }, undefined, 'v')
      ).rejects.toThrow('denied');
      dropView.mockRestore();
      expect(await snapshot()).toEqual(before);
      expect(await viewGrants('w')).toEqual([]);

      const saved = await adapter.createOrReplaceView(DB, { ...loaded, name: 'w' }, undefined, 'v');
      expect(saved).toEqual({ warnings: [], isRenamed: true });
      expect((await snapshot()).views).toEqual([
        before.views[0],
        { ...before.views[1], TABLE_NAME: 'w' }
      ]);
      expect(await viewGrants('w')).toEqual(held);
      expect(held).toHaveLength(2);
    });
  });
});
