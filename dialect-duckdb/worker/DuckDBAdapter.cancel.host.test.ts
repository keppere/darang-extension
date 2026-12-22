import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { DuckdbOptions } from '@ext/dialect-duckdb/shared';
import { DuckDBAdapter } from './DuckDBAdapter';

const adapters: DuckDBAdapter[] = [];

function makeConfig(filePath = ':memory:', duckdbOptions?: DuckdbOptions): ConnectionConfig {
  return {
    id: 'c',
    name: 'c',
    dialect: 'duckdb',
    host: '',
    port: 0,
    user: '',
    filePath,
    duckdbOptions
  };
}

async function open(filePath = ':memory:', options?: DuckdbOptions): Promise<DuckDBAdapter> {
  const adapter = new DuckDBAdapter();
  adapters.push(adapter);
  await adapter.connect(makeConfig(filePath, options), '');
  return adapter;
}

afterEach(async () => {
  for (const a of adapters.splice(0)) await a.disconnect();
});

describe('DuckDB cancellation without queryId (DUCK-01)', () => {
  const LONG = 'SELECT count(*) FROM range(100000000000) a, range(1000) b';

  it('terminate() with nothing running does not throw', async () => {
    const db = await open();
    await expect(db.terminate()).resolves.toBeUndefined();
  });

  it('terminate() stops a running query with no queryId within 3s and leaves connection usable', async () => {
    const db = await open();
    // QueryEditor calls api.query.execute without queryId
    const running = db.query(LONG);
    const assertion = expect(running).rejects.toMatchObject({ code: 'ECANCEL' });
    await new Promise(r => setTimeout(r, 200));
    const start = Date.now();
    await db.terminate();
    await assertion;
    expect(Date.now() - start).toBeLessThan(3000);
    expect(db.running.size).toBe(0);

    // Same connection is still usable
    const res = await db.query('SELECT 42 AS x');
    expect(res.rows).toEqual([{ x: 42 }]);
  });

  it('terminate() cancels a second statement queued behind the first on the shared session', async () => {
    const db = await open();
    let q2Started = false;
    const q1 = db.query(LONG);
    const q2 = (async () => {
      // Queued on mainLock behind q1
      const res = await db.query('SELECT 100 AS val');
      q2Started = true;
      return res;
    })();

    const assertion1 = expect(q1).rejects.toMatchObject({ code: 'ECANCEL' });
    const assertion2 = expect(q2).rejects.toMatchObject({ code: 'ECANCEL' });

    await new Promise(r => setTimeout(r, 200));
    await db.terminate();

    await Promise.all([assertion1, assertion2]);
    expect(q2Started).toBe(false);

    // Afterwards, a new statement can run on the shared session
    const res = await db.query('SELECT 7 AS val');
    expect(res.rows).toEqual([{ val: 7 }]);
  });
});

describe('DuckDB extension install gate (DUCK-07)', () => {
  const REFUSAL_MSG =
    "Extension installs are off for this connection. Turn on 'Allow DuckDB to download and install extensions' in the connection options to install one.";

  it('refuses INSTALL statement when extension install option is off (default)', async () => {
    const db = await open(':memory:');
    await expect(db.query('INSTALL fake_extension_xyz;')).rejects.toThrow(REFUSAL_MSG);
  });

  it('refuses FORCE INSTALL statement case-insensitively and with leading comments', async () => {
    const db = await open(':memory:');
    await expect(
      db.query('-- comment\n/* block */\n  force  install  fake_ext_xyz;')
    ).rejects.toThrow(REFUSAL_MSG);
  });

  it('refuses INSTALL inside a multi-statement script before the engine sees it', async () => {
    const db = await open(':memory:');
    await expect(db.query('SELECT 1; INSTALL fake_extension_xyz;')).rejects.toThrow(REFUSAL_MSG);
  });

  it('allows LOAD statement when extension install option is off', async () => {
    const db = await open(':memory:');
    // LOAD is allowed through to DuckDB; fails with DuckDB error, NOT the gate refusal
    const err = await db.query('LOAD nonexistent_ext;').catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain('Extension installs are off');
  });

  it('does not refuse INSTALL when allowExtensionInstall is true', async () => {
    const db = await open(':memory:', { allowExtensionInstall: true });
    // Reaches DuckDB; DuckDB fails trying to install the fake extension, but NOT the adapter gate
    const err = await db.query('INSTALL fake_extension_xyz;').catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain('Extension installs are off');
  });
});
