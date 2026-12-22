// ──────────────────────────────────────────────
// The stream viewer's state (R8 #484): the stream's info and groups, one group's consumers, a group's pending list
// read a page at a time, and the writes. The value pane remounts per key, so none of this outlives its key; a reply
// that a newer request overtook is dropped.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '@shared/utils/errors';
import type {
  RedisStreamAction,
  RedisStreamActionResult,
  RedisStreamConsumerInfo,
  RedisStreamOverview,
  RedisStreamPendingEntry,
  RedisStreamPendingPage
} from '@ext/dialect-redis/shared/redisStreams';
import { redisStreamsApi, type RedisStreamTarget } from '../redisStreams.api';

/** One pending page at a time; the user loads more. */
export const REDIS_PENDING_PAGE = 100;

type Load<T> =
  | { status: 'loading'; data: T | null; error: null }
  | { status: 'ready'; data: T; error: null }
  | { status: 'error'; data: T | null; error: string };

export interface RedisStreamOverviewState {
  readonly state: Load<RedisStreamOverview>;
  reload(): void;
}

export function useRedisStreamOverview(target: RedisStreamTarget): RedisStreamOverviewState {
  const [state, setState] = useState<Load<RedisStreamOverview>>({
    status: 'loading',
    data: null,
    error: null
  });
  const seq = useRef(0);
  const { connectionId, database, key } = target;

  /** Reads the info; state changes only when the reply lands. */
  const fetchInfo = useCallback(() => {
    const mine = ++seq.current;
    redisStreamsApi.info({ connectionId, database, key }).then(
      data => {
        if (mine === seq.current) setState({ status: 'ready', data, error: null });
      },
      (err: unknown) => {
        if (mine === seq.current) {
          setState(prev => ({ status: 'error', data: prev.data, error: errorMessage(err) }));
        }
      }
    );
  }, [connectionId, database, key]);

  const reload = useCallback(() => {
    setState(prev => ({ status: 'loading', data: prev.data, error: null }));
    fetchInfo();
  }, [fetchInfo]);

  // The pane remounts per key, so the first read starts from the initial loading state.
  useEffect(fetchInfo, [fetchInfo]);

  return { state, reload };
}

export interface RedisStreamConsumersState {
  readonly state: Load<RedisStreamConsumerInfo[]> | null;
  load(group: string): void;
  clear(): void;
}

export function useRedisStreamConsumers(target: RedisStreamTarget): RedisStreamConsumersState {
  const [state, setState] = useState<Load<RedisStreamConsumerInfo[]> | null>(null);
  const seq = useRef(0);
  const { connectionId, database, key } = target;

  const load = useCallback(
    (group: string) => {
      const mine = ++seq.current;
      setState({ status: 'loading', data: null, error: null });
      redisStreamsApi.consumers({ connectionId, database, key }, group).then(
        data => {
          if (mine === seq.current) setState({ status: 'ready', data, error: null });
        },
        (err: unknown) => {
          if (mine === seq.current)
            setState({ status: 'error', data: null, error: errorMessage(err) });
        }
      );
    },
    [connectionId, database, key]
  );

  const clear = useCallback(() => {
    seq.current++;
    setState(null);
  }, []);

  return { state, load, clear };
}

export interface RedisPendingFilter {
  readonly group: string;
  /** Consumer name bytes, base64. */
  readonly consumer?: string;
  readonly minIdleMs?: number;
}

export interface RedisPendingState {
  readonly filter: RedisPendingFilter | null;
  readonly summary: Omit<RedisStreamPendingPage, 'entries' | 'nextAfter'> | null;
  readonly entries: readonly RedisStreamPendingEntry[];
  readonly nextAfter: string | null;
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly error: string | null;
  show(filter: RedisPendingFilter): void;
  loadMore(): void;
  reload(): void;
}

export function useRedisStreamPending(target: RedisStreamTarget): RedisPendingState {
  const [filter, setFilter] = useState<RedisPendingFilter | null>(null);
  const [page, setPage] = useState<{
    summary: RedisPendingState['summary'];
    entries: RedisStreamPendingEntry[];
    nextAfter: string | null;
  }>({ summary: null, entries: [], nextAfter: null });
  const [status, setStatus] = useState<RedisPendingState['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const { connectionId, database, key } = target;

  const fetchPage = useCallback(
    (next: RedisPendingFilter, after: string | null) => {
      const mine = ++seq.current;
      setStatus('loading');
      setError(null);
      redisStreamsApi
        .pending(
          { connectionId, database, key },
          {
            group: next.group,
            count: REDIS_PENDING_PAGE,
            ...(after && { after }),
            ...(next.consumer && { consumer: next.consumer }),
            ...(next.minIdleMs && { minIdleMs: next.minIdleMs })
          }
        )
        .then(
          ({ entries, nextAfter, ...summary }) => {
            if (mine !== seq.current) return;
            setPage(prev => ({
              summary,
              entries: after ? [...prev.entries, ...entries] : entries,
              nextAfter
            }));
            setStatus('ready');
          },
          (err: unknown) => {
            if (mine !== seq.current) return;
            setError(errorMessage(err));
            setStatus('error');
          }
        );
    },
    [connectionId, database, key]
  );

  const show = useCallback(
    (next: RedisPendingFilter) => {
      setFilter(next);
      setPage({ summary: null, entries: [], nextAfter: null });
      fetchPage(next, null);
    },
    [fetchPage]
  );

  const loadMore = useCallback(() => {
    if (filter && page.nextAfter) fetchPage(filter, page.nextAfter);
  }, [fetchPage, filter, page.nextAfter]);

  const reload = useCallback(() => {
    if (filter) show(filter);
  }, [filter, show]);

  return { filter, ...page, status, error, show, loadMore, reload };
}

export interface RedisStreamWrites {
  readonly busy: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  clear(): void;
  /** Runs one write; on success sets `notice` to what `describe` says and returns the result, otherwise null. */
  run(
    action: RedisStreamAction,
    describe: (result: RedisStreamActionResult) => string
  ): Promise<RedisStreamActionResult | null>;
}

export function useRedisStreamWrites(target: RedisStreamTarget): RedisStreamWrites {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const { connectionId, database, key } = target;

  const clear = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  const run = useCallback<RedisStreamWrites['run']>(
    async (action, describe) => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const result = await redisStreamsApi.action({ connectionId, database, key }, action);
        setNotice(describe(result));
        return result;
      } catch (err) {
        setError(errorMessage(err));
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [connectionId, database, key]
  );

  return { busy, error, notice, clear, run };
}

/** Milliseconds as a short duration: `850 ms`, `12 s`, `4 min`, `3 h`, `2 d`. */
export function formatIdleMs(ms: string): string {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return 'n/a';
  if (value < 1_000) return `${value} ms`;
  const seconds = Math.floor(value / 1_000);
  if (seconds < 120) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}
