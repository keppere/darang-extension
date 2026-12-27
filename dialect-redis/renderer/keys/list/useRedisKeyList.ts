import { useCallback, useEffect, useEffectEvent, useReducer } from 'react';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { loadKeys, readKeyRows, type RedisKeySource } from './loadKeys';
import {
  initialKeyList,
  redisKeyListReducer,
  type RedisKeyListAction,
  type RedisKeyListState,
  type RedisKeyQuery
} from './redisKeyListReducer';

const log = rootLog.child('redis-keys');

export interface RedisKeyList {
  readonly state: RedisKeyListState;
  readonly dispatch: (action: RedisKeyListAction) => void;
  /** Reads one key's row again after a change; `previousKey` is its bytes before a rename. */
  readonly reloadRow: (key: RedisBytes, previousKey?: string) => Promise<void>;
}

/** The key table's rows: one request at a time, and a new one stops the one before it. */
export function useRedisKeyList(
  { connectionId, database }: RedisKeySource,
  initialQuery: RedisKeyQuery
): RedisKeyList {
  const [state, dispatch] = useReducer(redisKeyListReducer, initialQuery, initialKeyList);

  const load = useEffectEvent(async (requestId: number, signal: AbortSignal) => {
    const { request, query, position, rows } = state;
    if (!request) return;
    const startedAt = performance.now();
    try {
      await loadKeys({
        source: { connectionId, database },
        query,
        request,
        position,
        shownKeys: rows.map(({ key }) => key),
        signal,
        onLoaded: loaded => dispatch({ type: 'loaded', requestId, ...loaded }),
        onSortProgress: read => dispatch({ type: 'sortProgress', requestId, read })
      });
      const elapsedMs = Math.round(performance.now() - startedAt);
      dispatch({ type: 'finished', requestId, elapsedMs });
    } catch (err) {
      if (signal.aborted) return;
      log.warn('reading keys failed', { connectionId, database, mode: query.search.mode });
      dispatch({ type: 'failed', requestId, message: errorMessage(err) });
    }
  });

  const requestId = state.request?.id;
  useEffect(() => {
    if (requestId === undefined) return;
    const controller = new AbortController();
    void load(requestId, controller.signal);
    return () => controller.abort();
  }, [connectionId, database, requestId]);

  const reloadRow = useCallback(
    async (key: RedisBytes, previousKey = key.bytes) => {
      try {
        const source = { connectionId, database };
        const [row] = await readKeyRows(source, [key], new AbortController().signal);
        if (row) dispatch({ type: 'rowRead', row, previousKey });
        else dispatch({ type: 'rowsRemoved', keys: [previousKey] });
      } catch (err) {
        log.warn('reading a key again failed', { connectionId, database });
        dispatch({ type: 'rowsFailed', message: errorMessage(err) });
      }
    },
    [connectionId, database]
  );

  return { state, dispatch, reloadRow };
}
