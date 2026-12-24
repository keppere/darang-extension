import * as net from 'node:net';
import type {
  MongoClient,
  ServerHeartbeatFailedEvent,
  ServerHeartbeatSucceededEvent
} from 'mongodb';
import {
  failedServer,
  NO_ANSWER,
  noUsableServer,
  type TriedServer
} from '@ext/dialect-mongodb/shared';

/** The parts of a server's `hello` that say whether the connection can use it. */
interface HelloReply {
  readonly setName?: string;
  readonly msg?: string;
  /** A member of a set that is not set up yet. */
  readonly isreplicaset?: boolean;
  readonly isWritablePrimary?: boolean;
  readonly ismaster?: boolean;
}

/** Why the driver leaves out a server that answers. It drops such a server without a word. */
function misfit(
  { setName, msg, isreplicaset }: HelloReply,
  wantedSet: string | undefined,
  isOneOfSeveral: boolean
): string | undefined {
  if (isreplicaset) return undefined;
  const isAlone = !setName && msg !== 'isdbgrid';
  if (wantedSet) {
    if (setName === wantedSet) return undefined;
    if (setName) return `it is in the replica set "${setName}", not in "${wantedSet}"`;
    return `it is ${isAlone ? 'not in a replica set' : 'a router (mongos)'}, so "${wantedSet}" is not its replica set`;
  }
  if (isAlone && isOneOfSeveral) {
    return 'it is not in a replica set, so it cannot be one of several servers';
  }
  return undefined;
}

/** What the servers said while a client connected. */
export interface ServerWatch {
  /**
   * Rejects once no server that the connection names can be used. The driver itself retries until its selection timeout,
   * so a refused port or a wrong certificate would take ten seconds to say so.
   */
  readonly allFailed: Promise<never>;
  /** Every server so far, the ones that the connection names first. */
  tried(): TriedServer[];
  stop(): void;
}

export function watchServers(client: MongoClient): ServerWatch {
  const unusable = new Map<string, TriedServer>();
  const answered = new Map<string, TriedServer>();
  const seeds = () => client.options.hosts.map(String);
  let stop = () => {};
  const allFailed = new Promise<never>((_resolve, reject) => {
    const settle = (server: TriedServer) => {
      answered.delete(server.address);
      unusable.set(server.address, server);
      const named = seeds();
      if (named.length === 0 || !named.every(seed => unusable.has(seed))) return;
      reject(noUsableServer(tried()));
    };
    const onFailure = (event: ServerHeartbeatFailedEvent) =>
      settle(failedServer(event.connectionId, event.failure));
    const onAnswer = ({ connectionId: address, reply }: ServerHeartbeatSucceededEvent) => {
      const hello = reply as HelloReply;
      // Read here: an SRV name's TXT record can name the set, and is asked while the client connects.
      const reason = misfit(hello, client.options.replicaSet, seeds().length > 1);
      if (reason) {
        settle({ address, reason, code: 'MONGO_REPLICA_SET' });
        return;
      }
      unusable.delete(address);
      const isPrimary = hello.isWritablePrimary ?? hello.ismaster;
      answered.set(address, {
        address,
        reason: isPrimary ? 'it answers' : 'it answers, but is not the primary'
      });
    };
    client.on('serverHeartbeatFailed', onFailure);
    client.on('serverHeartbeatSucceeded', onAnswer);
    stop = () => {
      client.off('serverHeartbeatFailed', onFailure);
      client.off('serverHeartbeatSucceeded', onAnswer);
    };
  });
  const tried = () =>
    [...new Set([...seeds(), ...unusable.keys(), ...answered.keys()])].map(
      address => unusable.get(address) ?? answered.get(address) ?? { address, reason: NO_ANSWER }
    );
  // `stop` may come first, and nobody is left to hear a later rejection.
  allFailed.catch(() => {});
  return { allFailed, tried, stop: () => stop() };
}

/** Whether something accepts a TCP connection at `host:port` within `timeoutMs`. */
export function answers(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port, timeout: timeoutMs });
    const settle = (isUp: boolean) => {
      socket.destroy();
      resolve(isUp);
    };
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}
