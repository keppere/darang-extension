// ──────────────────────────────────────────────
// Async hook for loading a selected Redis key's metadata and paged read-only value.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import {
  REDIS_VALUE_PAGE,
  type RedisBytes,
  type RedisKeyInfo,
  type RedisValuePage
} from '@ext/dialect-redis/shared/redisKeys';
import { mergeRedisValuePage, valuePageNextCursor } from './redisKeysFormat';
import { cancelRedisRequest } from './useRedisKeyScan';

const log = rootLog.child('redis-keys');

let nextValueReqSeq = 1;
const valueReqId = (kind: string) => `val-${kind}-${nextValueReqSeq++}`;

export interface RedisKeyValueState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly info: RedisKeyInfo | null;
  readonly value: RedisValuePage | null;
  readonly error: string | null;
  readonly loadingMore: boolean;
  readonly loadMoreError: string | null;
  readonly reloadToken: number;
  /** The key `info` was read for: a reload of the same key keeps it while it reads again (the stream tools stay). */
  readonly loadedKey?: string | null;
}

type Action =
  | { type: 'idle' }
  | { type: 'loading'; key: string }
  | { type: 'loaded'; key: string; info: RedisKeyInfo; value: RedisValuePage }
  | { type: 'error'; message: string }
  | { type: 'loadMoreStart' }
  | { type: 'loadMoreDone'; page: RedisValuePage }
  | { type: 'loadMoreError'; message: string }
  | { type: 'reload' };

const INITIAL: RedisKeyValueState = {
  status: 'idle',
  info: null,
  value: null,
  error: null,
  loadingMore: false,
  loadMoreError: null,
  reloadToken: 0
};

function reducer(state: RedisKeyValueState, action: Action): RedisKeyValueState {
  switch (action.type) {
    case 'idle':
      return { ...INITIAL, reloadToken: state.reloadToken };
    case 'loading':
      return {
        ...state,
        status: 'loading',
        info: action.key === state.loadedKey ? state.info : null,
        value: null,
        error: null,
        loadingMore: false,
        loadMoreError: null
      };
    case 'loaded':
      return {
        ...state,
        loadedKey: action.key,
        status: 'ready',
        info: action.info,
        value: action.value,
        error: null,
        loadingMore: false,
        loadMoreError: null
      };
    case 'error':
      return {
        ...state,
        status: 'error',
        error: action.message,
        loadingMore: false
      };
    case 'loadMoreStart':
      return { ...state, loadingMore: true, loadMoreError: null };
    case 'loadMoreDone':
      return {
        ...state,
        value: mergeRedisValuePage(state.value, action.page),
        loadingMore: false,
        loadMoreError: null
      };
    case 'loadMoreError':
      return { ...state, loadingMore: false, loadMoreError: action.message };
    case 'reload':
      return { ...state, reloadToken: state.reloadToken + 1 };
    default:
      return action satisfies never;
  }
}

export function useRedisKeyValue(
  connectionId: string,
  database: number,
  selectedKey: RedisBytes | null
) {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const keyBytes = selectedKey?.bytes ?? null;
  const selectionTokenRef = useRef(0);
  const loadMoreCancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    selectionTokenRef.current += 1;
    const token = selectionTokenRef.current;
    loadMoreCancelRef.current?.();
    loadMoreCancelRef.current = null;

    if (keyBytes === null) {
      dispatch({ type: 'idle' });
      return;
    }

    dispatch({ type: 'loading', key: keyBytes });
    let cancelled = false;
    let infoSettled = false;
    let valueSettled = false;
    const infoReqId = valueReqId('info');
    const pageReqId = valueReqId('page');

    void (async () => {
      try {
        const info = await extensionInvoke('redis:key-info', {
          connectionId,
          database,
          key: keyBytes,
          requestId: infoReqId
        });
        infoSettled = true;
        if (cancelled || token !== selectionTokenRef.current) return;

        const value = await extensionInvoke('redis:read-value', {
          connectionId,
          database,
          key: keyBytes,
          count: REDIS_VALUE_PAGE,
          requestId: pageReqId
        });
        valueSettled = true;
        if (cancelled || token !== selectionTokenRef.current) return;

        dispatch({ type: 'loaded', key: keyBytes, info, value });
      } catch (err) {
        infoSettled = true;
        valueSettled = true;
        if (cancelled || token !== selectionTokenRef.current) return;
        const message = errorMessage(err);
        log.warn('key read failed', { connectionId, database, error: message });
        dispatch({ type: 'error', message });
      }
    })();

    return () => {
      cancelled = true;
      loadMoreCancelRef.current?.();
      loadMoreCancelRef.current = null;
      if (!infoSettled) cancelRedisRequest(connectionId, infoReqId);
      if (!valueSettled) cancelRedisRequest(connectionId, pageReqId);
    };
  }, [connectionId, database, keyBytes, state.reloadToken]);

  const loadMore = useCallback(() => {
    if (keyBytes === null || !state.value || state.loadingMore) return;
    const nextCursor = valuePageNextCursor(state.value);
    if (nextCursor === null) return;

    const token = selectionTokenRef.current;
    const reqId = valueReqId('more');
    let cancelled = false;
    let settled = false;
    loadMoreCancelRef.current?.();
    loadMoreCancelRef.current = () => {
      cancelled = true;
      if (!settled) cancelRedisRequest(connectionId, reqId);
    };

    dispatch({ type: 'loadMoreStart' });
    void (async () => {
      try {
        const page = await extensionInvoke('redis:read-value', {
          connectionId,
          database,
          key: keyBytes,
          cursor: nextCursor,
          count: REDIS_VALUE_PAGE,
          requestId: reqId
        });
        settled = true;
        if (cancelled || token !== selectionTokenRef.current) return;
        dispatch({ type: 'loadMoreDone', page });
      } catch (err) {
        settled = true;
        if (cancelled || token !== selectionTokenRef.current) return;
        const message = errorMessage(err);
        log.warn('value load-more failed', { connectionId, database, error: message });
        dispatch({ type: 'loadMoreError', message });
      }
    })();
  }, [connectionId, database, keyBytes, state.value, state.loadingMore]);

  const reload = useCallback(() => {
    dispatch({ type: 'reload' });
  }, []);

  return { state, loadMore, reload };
}
