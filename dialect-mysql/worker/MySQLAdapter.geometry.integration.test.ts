import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MySQLAdapter } from './MySQLAdapter';

const SERVER = process.env.MYSQL_TEST || process.env.MYSQL_TEST_URL;
const DB = 'uat617_geometry';

const SHAPES = [
  'POINT(1.25 -2.5)',
  'LINESTRING(0 0,1 1,2 0.1)',
  'POLYGON((0 0,9 0,9 9,0 9,0 0),(1 1,2 1,2 2,1 1))',
  'MULTIPOINT(1 2,3 4)',
  'MULTILINESTRING((0 0,1 1),(2 2,3 3))',
  'MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((5 5,6 5,6 6,5 5)))',
  'GEOMETRYCOLLECTION(POINT(1 1),LINESTRING(0 0,2 2))',
  'SRID=4326;POINT(10 20)',
  'SRID=3857;POINT(10 20)'
];

describe.skipIf(!SERVER)('geometry columns', () => {
  const adapter = new MySQLAdapter();
  const cell = async (id: number) => {
    const { rows } = await adapter.query<{ g: string }>(`SELECT g FROM t WHERE id = ${id}`, [], DB);
    return rows[0].g;
  };

  beforeAll(async () => {
    const url = new URL(SERVER!);
    const config: ConnectionConfig = {
      id: 'mysql-geometry',
      name: 'MySQL geometry',
      dialect: 'mysql',
      host: url.hostname,
      port: Number(url.port),
      user: url.username
    };
    await adapter.connect(config, decodeURIComponent(url.password));
    await adapter.query(`DROP DATABASE IF EXISTS ${DB}`);
    await adapter.query(`CREATE DATABASE ${DB}`);
    await adapter.query('CREATE TABLE t (id INT PRIMARY KEY, g GEOMETRY)', [], DB);
  });

  afterAll(async () => {
    await adapter.query(`DROP DATABASE IF EXISTS ${DB}`);
    await adapter.disconnect();
  });

  it.each(SHAPES)('reads back what was written: %s', async shape => {
    const [, srid = '0', text] = /^(?:SRID=(\d+);)?(.*)$/.exec(shape)!;
    await adapter.query('DELETE FROM t', [], DB);
    await adapter.insertRow(DB, 't', { id: 1, g: shape });
    expect(await cell(1)).toBe(shape);
    await adapter.query('INSERT INTO t VALUES (2, NULL)', [], DB);
    await adapter.updateRow(DB, 't', { id: 2 }, { g: await cell(1) });
    const { rows } = await adapter.query(
      `SELECT COUNT(*) AS n FROM t
       WHERE ST_AsBinary(g) = ST_AsBinary(ST_GeomFromText('${text}', ${srid})) AND ST_SRID(g) = ${srid}`,
      [],
      DB
    );
    expect(rows[0]).toEqual({ n: 2 });
  });

  it('reads NULL and refuses a text that is no geometry', async () => {
    await adapter.query('REPLACE INTO t VALUES (3, NULL)', [], DB);
    expect(await cell(3)).toBeNull();
    await expect(adapter.updateRow(DB, 't', { id: 3 }, { g: 'nope' })).rejects.toThrow(/geometry/i);
  });

  it('refuses a mistyped shape and keeps what is there', async () => {
    await adapter.query('DELETE FROM t', [], DB);
    await adapter.insertRow(DB, 't', { id: 1, g: 'POINT(7 8)' });
    for (const g of ['POINT(oops)', 'SRID=4326;POINT(1)', 'POLYGON((0 0,1 1))']) {
      await expect(adapter.updateRow(DB, 't', { id: 1 }, { g })).rejects.toThrow(/geometry|GIS/i);
      await expect(adapter.insertRow(DB, 't', { id: 2, g })).rejects.toThrow(/geometry|GIS/i);
    }
    const { rows } = await adapter.query('SELECT id, g FROM t', [], DB);
    expect(rows).toEqual([{ id: 1, g: 'POINT(7 8)' }]);
  });
});
