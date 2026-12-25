import { EventEmitter } from 'node:events';
import { ReadPreference, type MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MongoAdapter } from './MongoAdapter';

vi.mock('@host/worker/log', () => {
  const log = { child: () => log, warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { log };
});

/** A replica set without a primary: whatever does not carry the connection's read preference finds no server. */
function setWithoutPrimary() {
  const readPreference = ReadPreference.secondaryPreferred;
  const reads = (options?: { readPreference?: ReadPreference }) => {
    if (options?.readPreference !== readPreference) throw new Error('No primary found.');
  };
  const command = async (body: object, options?: { readPreference?: ReadPreference }) => {
    reads(options);
    return 'buildInfo' in body ? { version: '8.0.0' } : { ok: 1 };
  };
  const listDatabases = async (options?: { readPreference?: ReadPreference }) => {
    reads(options);
    return { databases: [{ name: 'shop' }] };
  };
  const client = Object.assign(new EventEmitter(), {
    readPreference,
    options: { hosts: ['a:1'], directConnection: false },
    connect: async () => client,
    close: async () => {},
    db: () => ({ command, admin: () => ({ listDatabases }) })
  });
  return client as unknown as MongoClient;
}

describe('a replica set without a primary', () => {
  it('can be opened, pinged and listed when the connection reads from secondaries', async () => {
    const adapter = new MongoAdapter(setWithoutPrimary);
    const config: ConnectionConfig = {
      id: 'c',
      name: 'c',
      dialect: 'mongodb',
      host: 'a',
      port: 1,
      user: '',
      mongoOptions: { uriOptions: 'replicaSet=rs0&readPreference=secondaryPreferred' }
    };
    await adapter.connect(config, '');
    await expect(adapter.ping()).resolves.toBe(true);
    await expect(adapter.getDatabases()).resolves.toEqual(['shop']);
  });
});
