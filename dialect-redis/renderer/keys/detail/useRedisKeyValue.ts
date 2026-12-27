import { useCallback, useEffect, useReducer, useRef } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import {
  REDIS_VALUE_PAGE,
  type RedisKeyInfo,
  type RedisValuePage
} from '@ext/dialect-redis/shared/redisKeys';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';
import { mergeRedisValuePage, valuePageNextCursor } from '../redisKeysFormat';
import { readRedis } from '../redisRequest';
import type { RedisKeyTarget } from './redisDrafts.store';

const log = rootLog.child('redis-keys');

export interface RedisJsonAtPath {
  readonly path: string;
  /** What `JSON.GET` answered; null when nothing is there. */
  readonly text: string | null;
}

/** A key as it was read. */
export interface LoadedRedisKey {
  /** The key's bytes. */
  readonly key: string;
  readonly info: RedisKeyInfo;
  readonly readAt: number;
  readonly value: RedisValuePage | null;
  /** The value of a JSON document, which `value` does not hold. */
  readonly json: RedisJsonAtPath | null;
}

interface ValueState {
  readonly loaded: LoadedRedisKey | null;
  readonly error: string | null;
  readonly isLoadingMore: boolean;
}

type ValueAction =
  | { type: 'loaded'; loaded: LoadedRedisKey }
  | { type: 'loadingMore' }
  | { type: 'loadedMore'; key: string; page: RedisValuePage }
  | { type: 'failed'; message: string };

const NOTHING_READ: ValueState = { loaded: null, error: null, isLoadingMore: false };

function reducer(state: ValueState, action: ValueAction): ValueState {
  switch (action.type) {
    case 'loaded':
      return { loaded: action.loaded, error: null, isLoadingMore: false };
    case 'loadingMore':
      return { ...state, error: null, isLoadingMore: true };
    case 'loadedMore':
      if (state.loaded?.key !== action.key) return state;
      return {
        ...state,
        isLoadingMore: false,
        loaded: {
          ...state.loaded,
          value: mergeRedisValuePage(state.loaded.value, action.page)
        }
      };
    case 'failed':
      return { ...state, error: action.message, isLoadingMore: false };
  }
}

async function readKey(
  request: { connectionId: string; database: number; key: string },
  jsonPath: string,
  signal: AbortSignal
): Promise<LoadedRedisKey> {
  const { connectionId, key } = request;
  const info = await readRedis(connectionId, signal, requestId =>
    extensionInvoke('redis:key-info', { ...request, requestId })
  );
  const readAt = Date.now();
  if (info.type === REDIS_JSON_TYPE) {
    const found = await readRedis(connectionId, signal, requestId =>
      extensionInvoke('redis:json-get', { ...request, path: jsonPath, requestId })
    );
    const json = { path: jsonPath, text: found?.json ?? null };
    return { key, info, readAt, value: null, json };
  }
  const value = await readRedis(connectionId, signal, requestId =>
    extensionInvoke('redis:read-value', { ...request, count: REDIS_VALUE_PAGE, requestId })
  );
  return { key, info, readAt, value, json: null };
}

export interface RedisKeyValue extends Omit<ValueState, 'loaded'> {
  /** Null until the key is read. It stays while the same key is read again. */
  readonly loaded: LoadedRedisKey | null;
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  readonly reload: () => Promise<void>;
}

/** A key's facts and its value, read page by page. */
export function useRedisKeyValue(target: RedisKeyTarget, jsonPath: string): RedisKeyValue {
  const [state, dispatch] = useReducer(reducer, NOTHING_READ);
  const { connectionId, database } = target;
  const key = target.key.bytes;
  const running = useRef<AbortController | null>(null);

  /** One read at a time: a new one stops the one before it. */
  const read = useCallback(
    async (work: (signal: AbortSignal) => Promise<ValueAction>) => {
      running.current?.abort();
      const controller = new AbortController();
      running.current = controller;
      try {
        const action = await work(controller.signal);
        if (!controller.signal.aborted) dispatch(action);
      } catch (err) {
        if (controller.signal.aborted) return;
        log.warn('reading a key failed', { connectionId, database });
        dispatch({ type: 'failed', message: errorMessage(err) });
      }
    },
    [connectionId, database]
  );

  const reload = useCallback(
    () =>
      read(async signal => ({
        type: 'loaded',
        loaded: await readKey({ connectionId, database, key }, jsonPath, signal)
      })),
    [read, connectionId, database, key, jsonPath]
  );
  useEffect(() => {
    void reload();
    return () => running.current?.abort();
  }, [reload]);

  const loaded = state.loaded?.key === key ? state.loaded : null;
  const cursor = loaded?.value ? valuePageNextCursor(loaded.value) : null;
  const loadMore = () => {
    if (cursor === null || state.isLoadingMore) return;
    dispatch({ type: 'loadingMore' });
    void read(async signal => ({
      type: 'loadedMore',
      key,
      page: await readRedis(connectionId, signal, requestId =>
        extensionInvoke('redis:read-value', {
          connectionId,
          database,
          key,
          cursor,
          count: REDIS_VALUE_PAGE,
          requestId
        })
      )
    }));
  };
  return { ...state, loaded, hasMore: cursor !== null, loadMore, reload };
}
