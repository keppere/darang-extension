import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const DB = `darang_objects_${process.pid}`;

const config = (database: string): ConnectionConfig => ({
  id: 'mssql-objects',
  name: 'mssql-objects',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database,
  mssqlOptions: { authType: 'sql' }
});

describe.skipIf(!host)('SQL Server objects and exact values', { timeout: 60_000 }, () => {
  const adapter = new MSSQLAdapter();
  const run = (sql: string) => adapter.query(sql, [], DB);
  const rows = async (sql: string) => (await run(sql)).rows;

  beforeAll(async () => {
    await adapter.connect(config('master'), process.env.MSSQL_TEST_PASSWORD ?? '');
    await adapter.query(`CREATE DATABASE [${DB}]`);
    await run(
      'CREATE TABLE dbo.t (id INT NOT NULL PRIMARY KEY, n INT NOT NULL, note NVARCHAR(50))'
    );
    await run("INSERT INTO dbo.t VALUES (1, 10, N'a'), (2, 20, N'b')");
  }, 60_000);

  afterAll(async () => {
    await adapter.vacateDatabase(DB);
    await adapter.query(
      `ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}]`
    );
    await adapter.disconnect();
  }, 60_000);

  it('renames a view and keeps its column names, options, indexes and comment', async () => {
    await run(
      '-- for the report\nCREATE VIEW dbo.[v]]old] (k, total) WITH SCHEMABINDING, VIEW_METADATA AS SELECT id, n FROM dbo.t'
    );
    await run('CREATE UNIQUE CLUSTERED INDEX ix_k ON dbo.[v]]old] (k DESC)');
    await run('CREATE INDEX a_total ON dbo.[v]]old] (total)');
    const view = await adapter.getView(DB, 'v]old', 'dbo');
    await expect(
      adapter.createOrReplaceView(DB, { ...view, schemaBinding: false }, 'dbo', 'v]old')
    ).rejects.toThrow(/has indexes/);

    const result = await adapter.createOrReplaceView(
      DB,
      { ...view, name: "v'new", body: `${view.body} WHERE n > 10` },
      'dbo',
      'v]old'
    );

    expect(result).toEqual({ warnings: [], isRenamed: true });
    expect(await rows('SELECT name FROM sys.views')).toEqual([{ name: "v'new" }]);
    expect(await rows("SELECT * FROM dbo.[v'new]")).toEqual([{ k: 2, total: 20 }]);
    const [{ definition }] = await rows('SELECT definition FROM sys.sql_modules');
    expect(definition).toMatch(/^-- for the report\nCREATE\s+VIEW \[dbo\]\.\[v'new\]/);
    expect(definition).toContain('VIEW_METADATA');
    expect(await adapter.getIndexes(DB, "v'new", 'dbo')).toMatchObject([
      { name: 'ix_k', unique: true, type: 'CLUSTERED', columns: ['k'], descending: [true] },
      { name: 'a_total', columns: ['total'] }
    ]);
  });

  it('leaves a view as it was when its new text is refused', async () => {
    await run('CREATE VIEW dbo.v_kept AS SELECT id FROM dbo.t');
    await expect(
      adapter.createOrReplaceView(
        DB,
        { name: 'v_other', body: 'SELECT nope FROM dbo.t' },
        'dbo',
        'v_kept'
      )
    ).rejects.toThrow(/nope/);
    expect(await rows("SELECT name FROM sys.views WHERE name LIKE 'v[_]%'")).toEqual([
      { name: 'v_kept' }
    ]);
  });

  it('keeps the options of a trigger, and that it is disabled', async () => {
    await run(
      'CREATE TRIGGER dbo.trg_has ON dbo.t WITH EXECUTE AS OWNER AFTER INSERT NOT FOR REPLICATION AS SET NOCOUNT ON'
    );
    await run('DISABLE TRIGGER dbo.trg_has ON dbo.t');
    const trigger = await adapter.getTrigger(DB, 'trg_has', 'dbo');
    expect(trigger.body).toBe('SET NOCOUNT ON');

    await adapter.updateTrigger(DB, 'trg_has', { ...trigger, name: 'trg_new' }, 'dbo');

    expect(
      await rows(
        `SELECT t.name, t.is_disabled, t.is_not_for_replication, m.execute_as_principal_id AS runs_as
           FROM sys.triggers t JOIN sys.sql_modules m ON m.object_id = t.object_id`
      )
    ).toEqual([{ name: 'trg_new', is_disabled: true, is_not_for_replication: true, runs_as: -2 }]);
  });

  it('gives back the new key with all its digits', async () => {
    await run(
      'CREATE TABLE dbo.long_key (id BIGINT IDENTITY(100000000000000020, 1) PRIMARY KEY, v INT)'
    );
    const { insertId } = await adapter.insertRow(DB, 'long_key', { v: 1 });
    expect(insertId).toBe('100000000000000020');
    expect(await adapter.deleteRow(DB, 'long_key', { id: insertId })).toEqual({ affectedRows: 1 });
  });

  it('changes the row whose key the driver would round', async () => {
    await run(
      `CREATE TABLE dbo.exact (amount DECIMAL(38,10) NOT NULL, at DATETIMEOFFSET(7) NOT NULL, bin VARBINARY(8) NOT NULL,
         price MONEY, v INT, PRIMARY KEY (amount, at, bin))`
    );
    await run(
      `INSERT INTO dbo.exact VALUES
        (1234567890123456789012345678.1234567891, '2026-01-15 08:00:00.7654321 -05:00', 0xCAFE, 922337203685477.5807, 0),
        (1234567890123456789012345678.1234567892, '2026-01-15 08:00:00.7654322 -05:00', 0xCAFE, -0.0001, 0)`
    );
    const [first, second] = await rows('SELECT * FROM dbo.exact ORDER BY amount');
    expect(first).toMatchObject({
      amount: '1234567890123456789012345678.1234567891',
      at: '2026-01-15 08:00:00.7654321 -05:00',
      price: '922337203685477.5807'
    });
    expect(second.price).toBe(-0.0001);

    const key = { amount: first.amount, at: first.at, bin: first.bin };
    expect(await adapter.updateRow(DB, 'exact', key, { v: 1 })).toEqual({ affectedRows: 1 });
    expect(await rows('SELECT v FROM dbo.exact ORDER BY amount')).toEqual([{ v: 1 }, { v: 0 }]);
    expect(await adapter.updateRow(DB, 'exact', key, { bin: new Uint8Array([1, 2]) })).toEqual({
      affectedRows: 1
    });
    expect(
      await adapter.deleteRow(DB, 'exact', {
        amount: second.amount,
        at: second.at,
        bin: second.bin
      })
    ).toEqual({ affectedRows: 1 });
    expect(await rows('SELECT v, bin FROM dbo.exact')).toEqual([{ v: 1, bin: '0x0102' }]);
  });
});
