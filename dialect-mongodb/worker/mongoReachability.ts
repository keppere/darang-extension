import * as net from 'node:net';
import type { MongoClient, ServerHeartbeatFailedEvent } from 'mongodb';
import { mongoServerFailure } from '@ext/dialect-mongodb/shared';

/**
 * Rejects once every server the connection names has failed its first check. The driver itself retries until its
 * selection timeout, so a refused port or a wrong certificate would take ten seconds to say so. `stop` ends the watch.
 */
export function watchForUnreachableSeeds(client: MongoClient): {
  allFailed: Promise<never>;
  stop: () => void;
} {
  const failures = new Map<string, Error>();
  let stop = () => {};
  const allFailed = new Promise<never>((_resolve, reject) => {
    const onFailure = (event: ServerHeartbeatFailedEvent) => {
      failures.set(event.connectionId, event.failure);
      const seeds = client.options.hosts.map(String);
      if (seeds.length === 0 || !seeds.every(seed => failures.has(seed))) return;
      const [address] = seeds;
      reject(mongoServerFailure(address, failures.get(address)));
    };
    client.on('serverHeartbeatFailed', onFailure);
    stop = () => client.off('serverHeartbeatFailed', onFailure);
  });
  // `stop` may come first, and nobody is left to hear a later rejection.
  allFailed.catch(() => {});
  return { allFailed, stop };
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
