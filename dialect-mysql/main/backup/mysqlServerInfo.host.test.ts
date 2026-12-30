import { describe, it, expect } from 'vitest';
import type { DatabaseAdapter, ServerIdentity } from '@host/main/backup';
import {
  checkMirrorCompatibility,
  findInaccessibleTables,
  mirrorVersionNote,
  parseServerVersion,
  preflightBackup
} from './mysqlServerInfo';

const id = (over: Partial<ServerIdentity>): ServerIdentity => ({
  flavor: 'mysql',
  version: '8.0.46',
  series: '8.0',
  pin: 'uuid:a',
  maxAllowedPacket: 0,
  ...over
});

describe('parseServerVersion', () => {
  it('reads the flavour and release series', () => {
    expect(parseServerVersion('8.0.46-0ubuntu0.24.04.4')).toEqual({
      flavor: 'mysql',
      series: '8.0'
    });
    expect(parseServerVersion('5.7.44-log')).toEqual({ flavor: 'mysql', series: '5.7' });
    expect(parseServerVersion('10.11.6-MariaDB-log')).toEqual({
      flavor: 'mariadb',
      series: '10.11'
    });
    expect(parseServerVersion('5.5.5-10.6.12-MariaDB')).toEqual({
      flavor: 'mariadb',
      series: '10.6'
    });
    expect(parseServerVersion('9.1.0')).toEqual({ flavor: 'mysql', series: '9.1' });
  });
});

describe('checkMirrorCompatibility', () => {
  it('accepts the same flavour and series on two servers', () => {
    expect(checkMirrorCompatibility(id({}), id({ pin: 'uuid:b', version: '8.0.12' }))).toBeNull();
  });

  it('refuses one server mirrored onto itself', () => {
    expect(checkMirrorCompatibility(id({}), id({}))).toMatch(/same server/);
  });

  it('refuses another flavour', () => {
    expect(checkMirrorCompatibility(id({}), id({ pin: 'uuid:b', flavor: 'mariadb' }))).toMatch(
      /kind of server/
    );
  });

  it('accepts MySQL 8.0 and 8.4 in either direction: a mirror does not need the same version', () => {
    const v80 = id({ version: '8.0.45', series: '8.0' });
    const v84 = id({ pin: 'uuid:b', version: '8.4.11', series: '8.4' });
    expect(checkMirrorCompatibility(v80, v84)).toBeNull();
    expect(checkMirrorCompatibility(v84, { ...v80, pin: 'uuid:c' })).toBeNull();
  });

  it('accepts any pair of releases of one flavour: the version is a note, not a gate', () => {
    const maria = (series: string, pin: string) =>
      id({ flavor: 'mariadb', series, version: `${series}.1-MariaDB`, pin });
    expect(checkMirrorCompatibility(maria('10.11', 'a'), maria('11.4', 'b'))).toBeNull();
    expect(checkMirrorCompatibility(maria('11.4', 'a'), maria('10.11', 'b'))).toBeNull();
    expect(checkMirrorCompatibility(maria('11.4', 'a'), maria('12.0', 'b'))).toBeNull();
    expect(checkMirrorCompatibility(maria('10.4', 'a'), maria('11.8', 'b'))).toBeNull();
    // MySQL across majors, both directions.
    expect(checkMirrorCompatibility(id({ series: '5.7' }), id({ pin: 'uuid:b' }))).toBeNull();
    expect(checkMirrorCompatibility(id({}), id({ pin: 'uuid:b', series: '5.7' }))).toBeNull();
    expect(checkMirrorCompatibility(id({}), id({ pin: 'uuid:b', series: '9.1' }))).toBeNull();
    expect(checkMirrorCompatibility(id({ series: '9.1' }), id({ pin: 'uuid:b' }))).toBeNull();
  });

  it('still refuses another flavour, whatever the versions', () => {
    expect(
      checkMirrorCompatibility(id({ series: '5.7' }), id({ pin: 'uuid:b', flavor: 'mariadb' }))
    ).toMatch(/kind of server/);
  });
});

describe('mirrorVersionNote', () => {
  const v = (version: string, series: string) => id({ version, series });

  it('says nothing for the same release', () => {
    expect(mirrorVersionNote(v('8.0.12', '8.0'), v('8.0.45', '8.0'))).toBeNull();
  });

  it('calls a newer destination the safe direction, and cautions about an older one', () => {
    expect(mirrorVersionNote(v('8.0.45', '8.0'), v('8.4.11', '8.4'))).toMatch(/safe direction/);
    const older = mirrorVersionNote(v('8.4.11', '8.4'), v('8.0.45', '8.0'))!;
    expect(older).toMatch(/older than the source/);
    expect(older).toMatch(/reported as failed/);
    // 10.11 is older than 11.4 although "10.11" > "10.4" as text and 11 > 10.
    expect(mirrorVersionNote(v('11.4.1', '11.4'), v('10.11.2', '10.11'))).toMatch(/older/);
  });

  it('says when the two releases are different major versions', () => {
    expect(mirrorVersionNote(v('8.0.45', '8.0'), v('5.7.44', '5.7'))).toMatch(
      /older than the source.*different major version/
    );
    expect(mirrorVersionNote(v('8.4.1', '8.4'), v('9.1.0', '9.1'))).toMatch(
      /newer than the source.*different major version/
    );
    expect(mirrorVersionNote(v('8.0.45', '8.0'), v('8.4.11', '8.4'))).not.toMatch(/major version/);
  });
});

describe('preflightBackup privilege gaps', () => {
  function makeAdapter(
    uuid: string,
    onQuery: (sql: string) => Record<string, unknown>[],
    version = '8.0.46'
  ): DatabaseAdapter {
    const query = async (sql: string) => {
      if (/VERSION\(\)/.test(sql)) {
        return { rows: [{ version, packet: 67108864, host: 'h', port: 3306 }] };
      }
      if (/server_uuid/.test(sql)) {
        return { rows: [{ uuid }] };
      }
      return { rows: onQuery(sql) };
    };
    return {
      quoteIdentifier: (n: string) => `\`${n}\``,
      query,
      beginReadSnapshot: async () => ({ snapshotId: 's', warnings: [], nonSnapshotTables: [] }),
      querySnapshot: (_id: string, sql: string) => query(sql),
      endReadSnapshot: async () => {}
    } as unknown as DatabaseAdapter;
  }

  it('detects privilege gaps when destination holds objects the source lacks grants for', async () => {
    const src = makeAdapter('src-uuid', sql => {
      if (/information_schema\.SCHEMATA/.test(sql)) return [{ x: 1 }];
      if (/information_schema\.TABLES/.test(sql)) {
        if (/SUM\(DATA_LENGTH/.test(sql)) return [{ bytes: 1024 }];
        return [{ TABLE_NAME: 'users', TABLE_TYPE: 'BASE TABLE' }];
      }
      if (/SELECT 1 FROM `shop`\.`users`/.test(sql)) return [{ 1: 1 }];
      if (/SHOW GRANTS/.test(sql)) {
        return [{ 'Grants for u@%': "GRANT SELECT ON `shop`.* TO 'u'@'%'" }];
      }
      return [];
    });

    const dst = makeAdapter('dst-uuid', sql => {
      if (/information_schema\.SCHEMATA/.test(sql)) return [{ x: 1 }];
      if (/information_schema\.TABLES/.test(sql)) {
        return [{ TABLE_NAME: 'users', TABLE_TYPE: 'BASE TABLE' }];
      }
      if (/information_schema\.ROUTINES/.test(sql)) {
        return [{ ROUTINE_NAME: 'calc', ROUTINE_TYPE: 'PROCEDURE' }];
      }
      if (/information_schema\.TRIGGERS/.test(sql)) {
        return [{ TRIGGER_NAME: 'trg_audit', EVENT_OBJECT_TABLE: 'users' }];
      }
      if (/information_schema\.EVENTS/.test(sql)) {
        return [{ EVENT_NAME: 'nightly_clean' }];
      }
      return [];
    });

    const res = await preflightBackup(src, dst, 'shop');
    expect(res.privilegeGaps).toContain(
      'The source account cannot see routines (needs EXECUTE or ALTER ROUTINE privilege).'
    );
    expect(res.privilegeGaps).toContain(
      'The source account cannot see events (needs the EVENT privilege).'
    );
    expect(res.privilegeGaps).toContain(
      'The source account cannot see triggers (needs the TRIGGER privilege).'
    );
  });

  it('reports no privilege gaps when account has full privileges', async () => {
    const src = makeAdapter('src-uuid', sql => {
      if (/information_schema\.SCHEMATA/.test(sql)) return [{ x: 1 }];
      if (/information_schema\.TABLES/.test(sql)) {
        if (/SUM\(DATA_LENGTH/.test(sql)) return [{ bytes: 1024 }];
        return [{ TABLE_NAME: 'users', TABLE_TYPE: 'BASE TABLE' }];
      }
      if (/SELECT 1 FROM `shop`\.`users`/.test(sql)) return [{ 1: 1 }];
      if (/SHOW GRANTS/.test(sql)) {
        return [{ 'Grants for u@%': "GRANT ALL PRIVILEGES ON *.* TO 'u'@'%'" }];
      }
      return [];
    });

    const dst = makeAdapter('dst-uuid', sql => {
      if (/information_schema\.SCHEMATA/.test(sql)) return [{ x: 1 }];
      if (/information_schema\.TABLES/.test(sql)) {
        return [{ TABLE_NAME: 'users', TABLE_TYPE: 'BASE TABLE' }];
      }
      if (/information_schema\.TRIGGERS/.test(sql)) {
        return [{ TRIGGER_NAME: 'trg_audit', EVENT_OBJECT_TABLE: 'users' }];
      }
      return [];
    });

    const res = await preflightBackup(src, dst, 'shop');
    expect(res.privilegeGaps).toHaveLength(0);
  });

  it('says nothing about the releases, the fit or the rights of a pair it refuses', async () => {
    const answers = (sql: string): Record<string, unknown>[] => {
      if (/information_schema\.SCHEMATA/.test(sql)) return [{ x: 1 }];
      if (/information_schema\.TABLES/.test(sql) && !/SUM/.test(sql)) {
        return [{ name: 'users', kind: 'BASE TABLE' }];
      }
      if (/SHOW CREATE TABLE/.test(sql)) {
        return [{ 'Create Table': 'CREATE TABLE `users` (`a` text COLLATE utf8mb4_0900_ai_ci)' }];
      }
      return [];
    };
    const res = await preflightBackup(
      makeAdapter('a', answers, '8.4.11'),
      makeAdapter('b', answers, '11.4.13-MariaDB'),
      'shop'
    );
    expect(res.compatibilityError).toMatch(/kind of server/);
    expect(res).toMatchObject({ versionNote: null, fitWarnings: [], privilegeGaps: [] });
  });

  it('says when it cannot be known whether the account may create the database', async () => {
    const src = makeAdapter('a', sql =>
      /information_schema\.SCHEMATA/.test(sql) ? [{ x: 1 }] : []
    );
    const dst = makeAdapter('b', sql => {
      if (/SHOW GRANTS/.test(sql)) throw new Error('no grants here');
      return [];
    });
    const res = await preflightBackup(src, dst, 'shop');
    expect(res.compatibilityError).toBeNull();
    expect(res.privilegeGaps).toContainEqual(
      expect.stringMatching(/could not be checked.*may create the database "shop"/)
    );
  });
});

describe('findInaccessibleTables', () => {
  const q = (n: string) => `\`${n}\``;

  it('says which table a lock timeout was on, so the message can name it (UAT x3-1)', async () => {
    const lock = Object.assign(new Error('Lock wait timeout exceeded'), {
      code: 'ER_LOCK_WAIT_TIMEOUT',
      errno: 1205
    });
    const query = async (sql: string) => {
      if (sql.includes('`zzz`')) throw lock;
      return { rows: [], fields: [] };
    };
    const err = await findInaccessibleTables(query as never, 'db', ['aaa', 'zzz'], q).catch(e => e);
    expect(err).toBe(lock);
    expect((err as { backupTable?: string }).backupTable).toBe('zzz');
  });

  it('still lists the tables the account cannot read, and does not blame a table for a lost connection', async () => {
    const denied = new Error('SELECT command denied');
    const query = async (sql: string) => {
      if (sql.includes('`b`')) throw denied;
      return { rows: [], fields: [] };
    };
    expect(await findInaccessibleTables(query as never, 'db', ['a', 'b'], q)).toEqual(['b']);
  });
});

describe('preflightBackup check steps', () => {
  type Step = [string, string, string | undefined];

  const adapter = (
    uuid: string,
    sourceDb: boolean,
    tables: string[],
    denied?: string
  ): DatabaseAdapter => {
    const query = async (sql: string): Promise<{ rows: Record<string, unknown>[] }> => {
      if (denied && sql.includes(`\`${denied}\``)) throw new Error('SELECT command denied');
      if (/VERSION\(\)/.test(sql)) {
        return { rows: [{ version: '8.0.46', packet: 67108864, host: 'h', port: 3306 }] };
      }
      if (/server_uuid/.test(sql)) return { rows: [{ uuid }] };
      if (/information_schema\.SCHEMATA/.test(sql)) return { rows: sourceDb ? [{ x: 1 }] : [] };
      if (/SUM\(DATA_LENGTH/.test(sql)) return { rows: [{ bytes: 10 }] };
      if (/information_schema\.TABLES/.test(sql)) {
        return { rows: tables.map(name => ({ name, kind: 'BASE TABLE' })) };
      }
      if (/SHOW GRANTS/.test(sql))
        return { rows: [{ g: 'GRANT ALL PRIVILEGES ON *.* TO `u`@`%`' }] };
      return { rows: [] };
    };
    return {
      quoteIdentifier: (n: string) => `\`${n}\``,
      query,
      beginReadSnapshot: async () => ({ snapshotId: 's', warnings: [], nonSnapshotTables: [] }),
      querySnapshot: (_id: string, sql: string) => query(sql),
      endReadSnapshot: async () => {}
    } as unknown as DatabaseAdapter;
  };

  const record = () => {
    const steps: Step[] = [];
    return { steps, report: (s: string, st: string, d?: string) => steps.push([s, st, d]) };
  };

  it('reports each step, in order, with the table count while the tables are read', async () => {
    const { steps, report } = record();
    await preflightBackup(
      adapter('a', true, ['t1', 't2']),
      adapter('b', true, []),
      'shop',
      report as never
    );
    expect(steps.map(([s, st]) => `${s}:${st}`)).toEqual([
      'versions:running',
      'versions:done',
      'database:running',
      'database:done',
      'objects:running',
      'objects:done',
      'tables:running',
      'tables:running',
      'tables:running',
      'tables:done',
      'size:running',
      'size:done'
    ]);
    expect(steps.filter(([, , d]) => d).map(([, , d]) => d)).toEqual([
      '0 of 2 tables',
      '1 of 2 tables'
    ]);
  });

  it('skips the steps that need the source database when it does not exist', async () => {
    const { steps, report } = record();
    await preflightBackup(adapter('a', false, []), adapter('b', true, []), 'shop', report as never);
    const last = (step: string) => steps.filter(([s]) => s === step).at(-1)?.[1];
    expect(last('database')).toBe('failed');
    expect(last('tables')).toBe('skipped');
    expect(last('size')).toBe('skipped');
  });

  it('marks the tables step as a warning when the account cannot read one', async () => {
    const { steps, report } = record();
    const src = adapter('a', true, ['t1'], 't1');
    const res = await preflightBackup(src, adapter('b', true, []), 'shop', report as never);
    expect(res.inaccessibleTables).toEqual(['t1']);
    expect(steps.filter(([s]) => s === 'tables').at(-1)?.[1]).toBe('warning');
  });

  it('marks the versions step failed when the two servers cannot be mirrored', async () => {
    const { steps, report } = record();
    await preflightBackup(
      adapter('same', true, []),
      adapter('same', true, []),
      'shop',
      report as never
    );
    expect(steps.filter(([s]) => s === 'versions').at(-1)?.[1]).toBe('failed');
  });
});

describe('findInaccessibleTables progress', () => {
  it('tells how many tables are done before it reads each one', async () => {
    const seen: string[] = [];
    await findInaccessibleTables(
      (async () => ({ rows: [], fields: [] })) as never,
      'db',
      ['a', 'b', 'c'],
      n => `\`${n}\``,
      (done, total) => seen.push(`${done}/${total}`)
    );
    expect(seen).toEqual(['0/3', '1/3', '2/3']);
  });
});
