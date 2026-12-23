// ──────────────────────────────────────────────
// The stream viewer's live tail (R8 #484): opens the `redis.streamTail` dialect stream over its MessagePort (as the
// Pub/Sub tab does, R7), keeps the newest entries, and closes the stream when stopped, when the key changes and on
// unmount (StrictMode safe). Every batch is acked so the worker never stalls.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import {
  isRedisStreamTailMessage,
  type RedisStreamTailEntry
} from '@ext/dialect-redis/shared/redisStreams';
import { claimStreamTailPort, redisStreamsApi, type RedisStreamTarget } from '../redisStreams.api';

const log = rootLog.child('redis-streams');

/** The tail keeps this many entries, newest first. */
export const REDIS_TAIL_KEEP = 500;

export interface RedisStreamTail {
  readonly status: 'idle' | 'starting' | 'live' | 'ended';
  readonly entries: readonly RedisStreamTailEntry[];
  /** Entries the worker dropped because the window fell behind, plus those past the keep limit. */
  readonly dropped: number;
  readonly error: string | null;
  start(): void;
  stop(): void;
  clear(): void;
}

interface Session {
  cancelled: boolean;
  port: MessagePort | null;
  streamId: string | null;
  ac: AbortController;
}

export function useRedisStreamTail(target: RedisStreamTarget): RedisStreamTail {
  const [status, setStatus] = useState<RedisStreamTail['status']>('idle');
  const [entries, setEntries] = useState<RedisStreamTailEntry[]>([]);
  const [dropped, setDropped] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<Session | null>(null);
  const { connectionId, database, key } = target;

  const close = useCallback(() => {
    const current = session.current;
    session.current = null;
    if (!current) return;
    current.cancelled = true;
    current.ac.abort();
    if (current.port) {
      current.port.onmessage = null;
      current.port.close();
    }
    if (current.streamId) {
      const streamId = current.streamId;
      void bestEffort(
        () => redisStreamsApi.closeTail(connectionId, streamId),
        'close stream tail',
        log
      );
    }
  }, [connectionId]);

  const start = useCallback(() => {
    close();
    const mine: Session = {
      cancelled: false,
      port: null,
      streamId: null,
      ac: new AbortController()
    };
    session.current = mine;
    const requestId = crypto.randomUUID();
    setStatus('starting');
    setError(null);

    const portPromise = claimStreamTailPort(requestId, mine.ac.signal);
    const openPromise = redisStreamsApi.openTail({ connectionId, database, key }, requestId, '$');
    void Promise.all([openPromise, portPromise]).then(
      ([opened, claimed]) => {
        if (mine.cancelled) {
          claimed.port.close();
          void bestEffort(
            () => redisStreamsApi.closeTail(connectionId, opened.streamId),
            'close stream tail opened after stop',
            log
          );
          return;
        }
        mine.port = claimed.port;
        mine.streamId = opened.streamId;
        setStatus('live');
        claimed.port.onmessage = (event: MessageEvent<unknown>) => {
          if (mine.cancelled || !isRedisStreamTailMessage(event.data)) return;
          const msg = event.data;
          if (msg.kind === 'batch') {
            claimed.port.postMessage({ kind: 'ack', seq: msg.seq });
            const fresh = [...msg.items].reverse();
            setEntries(prev => {
              const next = [...fresh, ...prev];
              if (next.length > REDIS_TAIL_KEEP) setDropped(d => d + next.length - REDIS_TAIL_KEEP);
              return next.slice(0, REDIS_TAIL_KEEP);
            });
            if (msg.dropped > 0) setDropped(d => d + msg.dropped);
            return;
          }
          setStatus('ended');
          setError(msg.error ?? null);
          claimed.port.close();
          mine.port = null;
          mine.streamId = null;
        };
        claimed.port.start();
      },
      (err: unknown) => {
        if (mine.cancelled) {
          void bestEffort(
            () => openPromise.then(res => redisStreamsApi.closeTail(connectionId, res.streamId)),
            'close late stream tail',
            log
          );
          void bestEffort(
            () => portPromise.then(claimed => claimed.port.close()),
            'close late stream tail port',
            log
          );
          return;
        }
        session.current = null;
        setStatus('ended');
        setError(errorMessage(err));
      }
    );
  }, [close, connectionId, database, key]);

  const stop = useCallback(() => {
    close();
    setStatus(prev => (prev === 'idle' ? prev : 'ended'));
  }, [close]);

  const clear = useCallback(() => {
    setEntries([]);
    setDropped(0);
  }, []);

  // The value pane remounts per key; unmount closes the tail.
  useEffect(() => close, [close]);

  return { status, entries, dropped, error, start, stop, clear };
}
