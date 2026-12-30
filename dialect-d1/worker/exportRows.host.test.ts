import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asReal } from '@ext/dialect-sqlite/shared/family/sqliteValues';
import { D1Adapter } from './D1Adapter';
import { FAKE_CONFIG, FakeD1Api } from './testing/fakeD1Api';
import { d1ExportRows } from '../shared/exportRows';

type Context = Parameters<typeof d1ExportRows>[0];

describe('d1ExportRows', () => {
  let api: FakeD1Api;
  let adapter: D1Adapter;

  beforeEach(async () => {
    api = new FakeD1Api();
    vi.stubGlobal('fetch', api.fetch);
    adapter = new D1Adapter();
    await adapter.connect(FAKE_CONFIG, '');
  });

  afterEach(() => vi.unstubAllGlobals());

  const exported = async (tableName: string, format: Context['format'], keyCols: string[] = []) => {
    const plan = await d1ExportRows({
      adapter: adapter,
      database: 'my-db',
      tableName,
      keyCols,
      quote: name => adapter.quoteIdentifier(name),
      format
    });
    const { rows } = await adapter.query(`SELECT ${plan.select} FROM "${tableName}"`, [], 'my-db');
    return plan.formatRows(rows);
  };

  it('gives every value with the type it is stored with', async () => {
    api.exec(`
      CREATE TABLE t (id INTEGER, v, b BLOB, g INTEGER AS (id) VIRTUAL);
      INSERT INTO t VALUES (9007199254740993, 9007199254740993, x'00FF10'), (1, 5.0, 5),
        (-9223372036854775808, 9e999, NULL), (2, '9007199254740993', '5');
    `);
    const [id, lowest] = ['9007199254740993', '-9223372036854775808'];
    expect(await exported('t', 'connection')).toEqual([
      { id, v: BigInt(id), b: Buffer.from([0, 255, 16]), g: id },
      { id: 1, v: asReal(5), b: 5, g: 1 },
      { id: lowest, v: asReal(Infinity), b: null, g: lowest },
      { id: 2, v: id, b: '5', g: 2 }
    ]);
  });

  it('gives an integer key of a column that converts nothing as one, for the next page', async () => {
    api.exec(`
      CREATE TABLE k (id ANY PRIMARY KEY, v ANY) STRICT;
      INSERT INTO k VALUES (9007199254740993, 5.0), ('9', 1);
    `);
    expect(await exported('k', 'csv', ['id'])).toEqual([
      { id: 9007199254740993n, v: 5 },
      { id: '9', v: 1 }
    ]);
  });

  it('refuses a table that is too wide to read exactly', async () => {
    api.exec(`CREATE TABLE wide (${Array.from({ length: 100 }, (_, i) => `c${i} TEXT`).join()})`);
    await expect(exported('wide', 'csv')).rejects.toThrow(/"wide" has 100 columns/);
  });
});
