import { connect } from 'node:net';
import { MongoClient, type Collection, type Document } from 'mongodb';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MongoAdapter } from '../MongoAdapter';

// The MongoDB lab of the darang repository (`e2e/mongo-lab/lab.sh up`), with its own test logins. `app` may read and write
// the database `lab` and nothing else.
export const isLabUp = !!process.env.MONGO_LAB_KEYS;
export const LAB_DATABASE = 'lab';
const PASSWORD = '123456';
export const LAB_LOGIN = { auth: { username: 'app', password: PASSWORD } };

export type TopologyName = 'standalone' | 'replica set' | 'sharded cluster';

/** Servers of another version, as in `replica set:27170,sharded cluster:27171`. Without it the tests use the whole lab. */
const OTHER_SERVERS = process.env.MONGO_LAB_SERVERS;

/** Whether there is a standalone server with TLS and a replica set with a secondary. */
export const isFullLab = isLabUp && !OTHER_SERVERS;

export const TOPOLOGIES: readonly (readonly [name: TopologyName, port: number])[] = OTHER_SERVERS
  ? OTHER_SERVERS.split(',').map(server => {
      const [name, port] = server.split(':');
      return [name as TopologyName, Number(port)] as const;
    })
  : [
      ['standalone', 27117],
      ['replica set', 27118],
      ['sharded cluster', 27120]
    ];

const portOf = (wanted: TopologyName) => TOPOLOGIES.find(([name]) => name === wanted)?.[1] ?? 0;
export const REPLICA_SET = portOf('replica set');
export const SHARDED = portOf('sharded cluster');
export const hasShardedLab = isLabUp && SHARDED !== 0;

/** The optional server with MongoDB Search (`lab.sh up search`). Its set knows it by another name: connect to it directly. */
export const SEARCH_PORT = Number(process.env.MONGO_LAB_SEARCH_PORT ?? 27121);

export function isSearchLabUp(): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(SEARCH_PORT, 'localhost');
    const end = (isUp: boolean) => {
      socket.destroy();
      resolve(isUp);
    };
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
}

export function labConfig(
  port: number,
  overrides: Partial<ConnectionConfig> = {}
): ConnectionConfig {
  return {
    id: 'mongo-integration',
    name: 'MongoDB',
    dialect: 'mongodb',
    host: 'localhost',
    port,
    user: 'app',
    connectTimeoutSec: 5,
    ...overrides
  };
}

export async function connectToLab(
  port: number,
  overrides: Partial<ConnectionConfig> = {}
): Promise<MongoAdapter> {
  const adapter = new MongoAdapter();
  await adapter.connect(labConfig(port, overrides), PASSWORD);
  return adapter;
}

/** A client next to the adapter's, for setting up and for changing things behind its back. */
export function labClient(port: number, user: 'app' | 'root' = 'app'): Promise<MongoClient> {
  return new MongoClient(`mongodb://localhost:${port}/?directConnection=true`, {
    auth: { username: user, password: PASSWORD }
  }).connect();
}

export async function shardCollection(
  root: MongoClient,
  collection: string,
  key: Document
): Promise<void> {
  await root.db('admin').command({ shardCollection: `${LAB_DATABASE}.${collection}`, key });
}

/** Takes some milliseconds for each document, without JavaScript on the server. */
export const SLOW_FILTER: Document = {
  $expr: {
    $gte: [
      {
        $reduce: {
          input: { $range: [0, 20_000] },
          initialValue: '$n',
          in: { $add: ['$$value', 1] }
        }
      },
      0
    ]
  }
};

export function insertNumbered(collection: Collection, count: number): Promise<unknown> {
  return collection.insertMany(Array.from({ length: count }, (_, n) => ({ n })));
}
