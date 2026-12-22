import { describe, it, expect } from 'vitest';
import type { ObjectDefinition } from '@host/main/backup';
import {
  assertCreateStatement,
  autoIncrementOf,
  createOnTarget,
  dropStatement,
  mirrorEventStatus,
  readDefinition,
  splitEventStatus
} from './mysqlObjects';

const q = (n: string) => `\`${n}\``;

describe('mirrorEventStatus', () => {
  it('is its own inverse, so a swapped direction restores the original', () => {
    for (const s of ['ENABLE', 'DISABLE', 'DISABLE ON SLAVE'] as const) {
      expect(mirrorEventStatus(mirrorEventStatus(s))).toBe(s);
    }
    expect(mirrorEventStatus('ENABLE')).toBe('DISABLE ON SLAVE');
    expect(mirrorEventStatus('DISABLE')).toBe('DISABLE');
  });
});

describe('splitEventStatus', () => {
  const head =
    "CREATE EVENT `e` ON SCHEDULE EVERY 1 DAY STARTS '2030-01-01 00:00:00' ON COMPLETION NOT PRESERVE";

  it('finds ENABLE, DISABLE and DISABLE ON SLAVE', () => {
    expect(splitEventStatus(`${head} ENABLE DO SELECT 1`)?.status).toBe('ENABLE');
    expect(splitEventStatus(`${head} DISABLE DO SELECT 1`)?.status).toBe('DISABLE');
    expect(splitEventStatus(`${head} DISABLE ON SLAVE DO SELECT 1`)?.status).toBe(
      'DISABLE ON SLAVE'
    );
  });

  it('reads MySQL 8.2+ DISABLE ON REPLICA as the same status as DISABLE ON SLAVE', () => {
    const split = splitEventStatus(`${head} DISABLE ON REPLICA COMMENT 'c' DO SELECT 1`)!;
    expect(split.status).toBe('DISABLE ON SLAVE');
    expect(split.pattern).toBe(`${head} @@EVENT_STATUS@@ COMMENT 'c' DO SELECT 1`);
  });

  it('leaves a status clause as a placeholder and the rest untouched', () => {
    const split = splitEventStatus(`${head} DISABLE ON SLAVE COMMENT 'c' DO SELECT 1`)!;
    expect(split.pattern).toBe(`${head} @@EVENT_STATUS@@ COMMENT 'c' DO SELECT 1`);
  });

  it('ignores the words inside quotes, comments and names', () => {
    const tricky =
      "CREATE EVENT `ENABLE` ON SCHEDULE EVERY 1 DAY COMMENT 'ENABLE DISABLE' DISABLE DO SELECT 'ENABLE'";
    const split = splitEventStatus(tricky)!;
    expect(split.status).toBe('DISABLE');
    expect(split.pattern).toContain("COMMENT 'ENABLE DISABLE' @@EVENT_STATUS@@ DO SELECT 'ENABLE'");
  });

  it('gives up at DO rather than reading the body', () => {
    expect(splitEventStatus('CREATE EVENT e ON SCHEDULE EVERY 1 DAY DO SELECT ENABLE')).toBeNull();
  });
});

describe('statements and definitions', () => {
  it('drops each kind of object by its own statement', () => {
    expect(dropStatement({ kind: 'trigger', name: 't' }, q)).toBe('DROP TRIGGER IF EXISTS `t`');
    expect(dropStatement({ kind: 'event', name: 'e' }, q)).toBe('DROP EVENT IF EXISTS `e`');
    expect(dropStatement({ kind: 'table', name: 'a' }, q)).toBe('DROP TABLE IF EXISTS `a`');
  });

  it('reads the counter out of a table definition', () => {
    expect(
      autoIncrementOf(
        'CREATE TABLE t (...) ENGINE=InnoDB AUTO_INCREMENT=42 DEFAULT CHARSET=utf8mb4'
      )
    ).toBe('42');
    expect(autoIncrementOf('CREATE TABLE t (id int)')).toBeNull();
  });

  it('only ever runs a CREATE of the right kind on the destination', () => {
    expect(() => assertCreateStatement({ kind: 'table', name: 't' }, 'DROP DATABASE x')).toThrow(
      /not a CREATE statement/
    );
    expect(() =>
      assertCreateStatement({ kind: 'view', name: 'v' }, 'CREATE TABLE t (a int)')
    ).toThrow();
    expect(() =>
      assertCreateStatement(
        { kind: 'view', name: 'v' },
        'CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v` AS select 1'
      )
    ).not.toThrow();
    expect(() =>
      assertCreateStatement(
        { kind: 'trigger', name: 't' },
        'CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET @x=1'
      )
    ).not.toThrow();
  });
});

describe('readDefinition and a statement typed with a closing semicolon', () => {
  const routine = (text: string) => ({
    rows: [{ sql_mode: 'STRICT', 'Create Function': text }]
  });

  it('gives the source (with the semicolon) and its copy (without) the same signature, so the run reports nothing to do', async () => {
    const ref = { kind: 'function', name: 'f' } as const;
    const source = await readDefinition(
      async () =>
        routine(
          'CREATE DEFINER=`root`@`%` FUNCTION `f`(x INT) RETURNS int DETERMINISTIC RETURN x + 1;'
        ),
      'db',
      ref,
      'source',
      q
    );
    const copy = await readDefinition(
      async () => routine('CREATE FUNCTION `f`(x INT) RETURNS int DETERMINISTIC RETURN x + 1'),
      'db',
      ref,
      'target',
      q
    );
    expect(copy!.signature).toBe(source!.signature);
    // The statement that is run keeps whatever the server printed.
    expect(source!.ddl.endsWith(';')).toBe(true);
  });
});

describe('readDefinition', () => {
  const eventRow = (status: string) => ({
    rows: [
      {
        sql_mode: 'STRICT',
        time_zone: 'SYSTEM',
        'Create Event': `CREATE DEFINER=\`root\`@\`localhost\` EVENT \`e\` ON SCHEDULE EVERY 1 DAY ON COMPLETION NOT PRESERVE ${status} DO SELECT 1`
      }
    ]
  });

  it('gives a source event and its mirrored copy the same signature', async () => {
    const source = await readDefinition(
      async () => eventRow('ENABLE'),
      'db',
      { kind: 'event', name: 'e' },
      'source',
      q
    );
    const copy = await readDefinition(
      async () => eventRow('DISABLE ON SLAVE'),
      'db',
      { kind: 'event', name: 'e' },
      'target',
      q
    );
    expect(copy!.signature).toBe(source!.signature);
    const edited = await readDefinition(
      async () => eventRow('ENABLE'),
      'db',
      { kind: 'event', name: 'e' },
      'target',
      q
    );
    expect(edited!.signature).not.toBe(source!.signature);
  });

  it('reads a MySQL 8.2+ replica copy (DISABLE ON REPLICA) as in sync, so no run re-creates the event', async () => {
    const source = await readDefinition(
      async () => eventRow('ENABLE'),
      'db',
      { kind: 'event', name: 'e' },
      'source',
      q
    );
    const copy = await readDefinition(
      async () => eventRow('DISABLE ON REPLICA'),
      'db',
      { kind: 'event', name: 'e' },
      'target',
      q
    );
    expect(copy!.signature).toBe(source!.signature);
    expect(copy!.eventStatus).toBe('DISABLE ON SLAVE');
  });

  it('strips the definer, so the account that ran the mirror owns the copy', async () => {
    const def = await readDefinition(
      async () => eventRow('ENABLE'),
      'db',
      { kind: 'event', name: 'e' },
      'source',
      q
    );
    expect(def!.ddl).not.toMatch(/DEFINER/);
  });

  it('treats a definition the account may not see as unknown, not absent', async () => {
    const def = await readDefinition(
      async () => ({ rows: [{ 'Create Procedure': null, sql_mode: '' }] }),
      'db',
      { kind: 'procedure', name: 'p' },
      'source',
      q
    );
    expect(def).toBeNull();
  });

  it('ignores the auto-increment counter when comparing tables', async () => {
    const make = (n: number) => async () => ({
      rows: [
        {
          'Create Table': `CREATE TABLE \`t\` (\`id\` int) ENGINE=InnoDB AUTO_INCREMENT=${n} DEFAULT CHARSET=utf8mb4`
        }
      ]
    });
    const a = await readDefinition(make(5), 'db', { kind: 'table', name: 't' }, 'source', q);
    const b = await readDefinition(make(900), 'db', { kind: 'table', name: 't' }, 'target', q);
    expect(a!.signature).toBe(b!.signature);
  });
});

describe('createOnTarget', () => {
  function recorder() {
    const sql: string[] = [];
    return {
      sql,
      query: async (s: string, params?: unknown[]) => {
        sql.push(params && params.length ? `${s} -- ${JSON.stringify(params)}` : s);
        return { rows: [] };
      }
    };
  }

  it('drops, sets the object’s sql_mode, creates, and puts the session back', async () => {
    const r = recorder();
    const def: ObjectDefinition = {
      ref: { kind: 'procedure', name: 'p' },
      ddl: 'CREATE PROCEDURE `p`() BEGIN SELECT 1; END',
      sqlMode: 'ANSI',
      signature: ''
    };
    await createOnTarget(r.query, def, q);
    expect(r.sql).toEqual([
      'DROP PROCEDURE IF EXISTS `p`',
      'SET SESSION sql_mode = ? -- ["ANSI"]',
      'CREATE PROCEDURE `p`() BEGIN SELECT 1; END',
      'SET SESSION sql_mode = ? -- ["NO_AUTO_VALUE_ON_ZERO"]'
    ]);
  });

  it('restores the session even when the CREATE fails', async () => {
    const sql: string[] = [];
    const failing = async (s: string, params?: unknown[]) => {
      sql.push(s + (params ? JSON.stringify(params) : ''));
      if (s.startsWith('CREATE')) throw new Error('boom');
      return { rows: [] };
    };
    await expect(
      createOnTarget(
        failing,
        {
          ref: { kind: 'trigger', name: 't' },
          ddl: 'CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET @x=1',
          sqlMode: 'X',
          signature: ''
        },
        q
      )
    ).rejects.toThrow('boom');
    expect(sql[sql.length - 1]).toContain('sql_mode');
  });

  it('writes an enabled source event disabled on the replica, in the event’s own time zone', async () => {
    const r = recorder();
    await createOnTarget(
      r.query,
      {
        ref: { kind: 'event', name: 'e' },
        ddl: 'CREATE EVENT `e` ON SCHEDULE EVERY 1 DAY ON COMPLETION NOT PRESERVE ENABLE DO SELECT 1',
        sqlMode: '',
        timeZone: 'Europe/Paris',
        eventStatus: 'ENABLE',
        signature: ''
      },
      q
    );
    expect(r.sql).toContain(
      'CREATE EVENT `e` ON SCHEDULE EVERY 1 DAY ON COMPLETION NOT PRESERVE DISABLE ON SLAVE DO SELECT 1'
    );
    expect(r.sql).toContain('SET SESSION time_zone = ? -- ["Europe/Paris"]');
    expect(r.sql[r.sql.length - 1]).toContain('["+00:00"]');
  });

  it('refuses a definition that is not a CREATE of its kind', async () => {
    const r = recorder();
    await expect(
      createOnTarget(
        r.query,
        { ref: { kind: 'view', name: 'v' }, ddl: 'DROP TABLE users', signature: '' },
        q
      )
    ).rejects.toThrow(/not a CREATE/);
    expect(r.sql).toEqual([]);
  });
});
