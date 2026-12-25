import { EventEmitter } from 'node:events';
import { Binary, MongoServerError, type MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { buildMongoClientSettings, mongoStopSettings } from './mongoClientOptions';
import { MongoServerKiller, trackMongoServers } from './mongoRunKiller';

vi.mock('@host/worker/log', () => {
  const log = { child: () => log, warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { log };
});

const ID = { id: new Binary(Buffer.alloc(16), 4) };

function killerFor(answers: Record<string, () => Promise<object>>) {
  const asked: string[] = [];
  const killer = new MongoServerKiller(
    () => Object.keys(answers),
    address => ({ uri: address, options: {} }),
    ({ uri }) => {
      asked.push(uri);
      const client = { db: () => ({ command: answers[uri] }), close: async () => {} };
      return client as unknown as MongoClient;
    }
  );
  return { killer, asked };
}

const ok = async () => ({ ok: 1 });
const refuse = async () => {
  throw new MongoServerError({ message: 'no', code: 115, codeName: 'CommandNotSupported' });
};
const silence = async () => {
  throw new Error('socket closed');
};

describe('MongoServerKiller', () => {
  it('asks every server and connects to each only once', async () => {
    const { killer, asked } = killerFor({ 'a:1': ok, 'b:2': ok });
    await expect(killer.killSession(ID)).resolves.toBe('killed');
    await expect(killer.killSession(ID)).resolves.toBe('killed');
    expect(asked).toEqual(['a:1', 'b:2']);
  });

  it('counts one silent server as no answer, before a refusal', async () => {
    await expect(killerFor({ a: ok, b: refuse }).killer.killSession(ID)).resolves.toBe('refused');
    await expect(killerFor({ a: refuse, b: silence }).killer.killSession(ID)).resolves.toBe(
      'unanswered'
    );
    await expect(killerFor({}).killer.killSession(ID)).resolves.toBe('unanswered');
  });
});

describe('trackMongoServers', () => {
  it('follows the servers that can run an operation', () => {
    const client = new EventEmitter();
    const servers = trackMongoServers(client as unknown as MongoClient);
    const change = (...list: [string, boolean][]) =>
      client.emit('topologyDescriptionChanged', {
        newDescription: {
          servers: new Map(
            list.map(([address, isDataBearing]) => [address, { address, isDataBearing }])
          )
        }
      });
    expect(servers()).toEqual([]);
    change(['a:1', true], ['arbiter:1', false]);
    expect(servers()).toEqual(['a:1']);
    change(['a:1', false], ['b:1', true]);
    expect(servers()).toEqual(['b:1']);
  });
});

describe('mongoStopSettings', () => {
  const config = {
    id: 'c',
    name: 'c',
    dialect: 'mongodb' as const,
    host: 'cluster.example.com',
    port: 27017,
    user: 'ann'
  };

  it('goes to one member with what an SRV name added, and without the pool options of the connection', () => {
    const base = buildMongoClientSettings(
      { ...config, mongoOptions: { servers: 'srv', uriOptions: 'maxPoolSize=1&minPoolSize=1' } },
      'secret'
    );
    const connected = { tls: true, loadBalanced: false, credentials: { source: 'users' } as never };
    const { uri, options } = mongoStopSettings(base, 'm1.example.com:27017', connected, false);
    expect(uri).toBe('mongodb://m1.example.com:27017/');
    expect(options).toMatchObject({
      tls: true,
      authSource: 'users',
      directConnection: true,
      minPoolSize: 0,
      auth: { username: 'ann', password: 'secret' }
    });
  });

  it('keeps the address of a tunnel', () => {
    const base = buildMongoClientSettings({ ...config, tunnelSocketPath: '/tmp/t.sock' }, 'secret');
    const connected = { tls: false, loadBalanced: false };
    expect(mongoStopSettings(base, 'localhost:27017', connected, true).uri).toBe(base.uri);
  });
});
