import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { PostgreSQLAdapterCore } from './PostgreSQLAdapter.core';
import { pgUserQueryTypes } from './pgValues';

/** A pool stand-in that only hands out a client; one assertion turns it into the `Pool` the adapter keeps. */
function asPool(fake: { connect: (...args: never[]) => unknown }): Pool {
  return fake as Pool;
}

/** A streamed `Query` as the fake client receives it. */
interface StreamedQuery {
  submit: unknown;
  types?: unknown;
  emit: (event: string, ...args: unknown[]) => boolean;
}

function setup() {
  const adapter = new PostgreSQLAdapterCore();
  adapter.config = {
    id: 'c',
    name: 'c',
    dialect: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    user: 'postgres',
    database: 'testdb'
  } as ConnectionConfig;
  adapter.currentDatabase = 'testdb';
  adapter.physicalDatabases.add('testdb');
  return adapter;
}

describe('PostgreSQLAdapter date/time delivery', () => {
  it('runs a user query with the exact-text type parsers', async () => {
    const adapter = setup();
    let seen: StreamedQuery | undefined;
    const client = {
      processID: 1,
      release: vi.fn(),
      getTransactionStatus: () => 'I',
      on: vi.fn(),
      removeListener: vi.fn(),
      query: vi.fn((q: string | StreamedQuery) => {
        if (typeof q !== 'string' && typeof q.submit === 'function') {
          seen = q;
          process.nextTick(() => q.emit('end', { rowCount: 0, fields: [] }));
        }
        return Promise.resolve({ rows: [], fields: [] });
      })
    };
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    await adapter.query('SELECT now()');

    expect(seen?.types).toBe(pgUserQueryTypes);
  });

  it('flags date/time result columns', async () => {
    const adapter = setup();
    const fields = await adapter.mapFields([
      { name: 'a', tableID: 0, columnID: 0, dataTypeID: 1184 },
      { name: 'b', tableID: 0, columnID: 0, dataTypeID: 1114 },
      { name: 'c', tableID: 0, columnID: 0, dataTypeID: 1082 },
      { name: 'd', tableID: 0, columnID: 0, dataTypeID: 1083 },
      { name: 'e', tableID: 0, columnID: 0, dataTypeID: 23 }
    ]);
    expect(fields.map(f => f.temporal)).toEqual([
      'instant',
      'wallclock',
      'date',
      'time',
      undefined
    ]);
    expect('temporal' in fields[4]).toBe(false);
  });
});
