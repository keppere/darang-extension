// ──────────────────────────────────────────────
// Async hooks for paged SCAN and visible-row key type lookups.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import {
  REDIS_KEY_TYPES_MAX,
  REDIS_SCAN_PAGE_KEYS,
  createKeyDeduper,
  type RedisBytes
} from '@ext/dialect-redis/shared/redisKeys';
import {
  appendKeysToTree,
  createKeyTree,
  type KeyTreeState
} from '@ext/dialect-redis/shared/redisKeyTree';
import { normalizeRedisMatchPattern } from './redisKeysFormat';
import { createInitialScanState, redisScanReducer, type RedisScanFilter } from './redisScanReducer';

const log = rootLog.child('redis-keys');

let nextRequestSeq = 1;
function makeRequestId(prefix: string): string {
  return `${prefix}-${nextRequestSeq++}`;
}

export function cancelRedisRequest(connectionId: string, requestId: string): void {
  void bestEffort(
    () => extensionInvoke('redis:cancel', { connectionId, requestId }),
    'cancel redis request',
    log
  );
}

/**
 * Drives sequential pull-based `redis:scan-keys` paging: at most one page in flight, capped at `state.target`
 * (initially `REDIS_KEY_LOAD_LIMIT`), cancelling any running page on filter change, refresh or unmount.
 */
export function useRedisKeyScan(
  connectionId: string,
  database: number,
  initialFilter?: RedisScanFilter
) {
  const [state, dispatch] = useReducer(redisScanReducer, initialFilter, createInitialScanState);

  const deduperCacheRef = useRef<{
    generation: number;
    cap: number;
    batchCount: number;
    deduper: ReturnType<typeof createKeyDeduper>;
  } | null>(null);

  const { generation, matchInput, typeFilter, batches, keyCount, cursor, target, status } = state;

  useEffect(() => {
    if (status !== 'scanning') return;
    let cancelled = false;
    let settled = false;
    const requestId = makeRequestId('scan');
    const match = normalizeRedisMatchPattern(matchInput);
    const remaining = Math.max(1, target - keyCount);
    const pageKeys = Math.min(REDIS_SCAN_PAGE_KEYS, remaining);

    void (async () => {
      try {
        const page = await extensionInvoke('redis:scan-keys', {
          connectionId,
          database,
          match,
          type: typeFilter || undefined,
          cursor,
          pageKeys,
          requestId
        });
        settled = true;
        if (cancelled) return;

        let cache = deduperCacheRef.current;
        if (!cache || cache.generation !== generation || cache.cap !== target) {
          const deduper = createKeyDeduper(target);
          for (const batch of batches) {
            for (const existing of batch) deduper.isNew(existing);
          }
          cache = { generation, cap: target, batchCount: batches.length, deduper };
          deduperCacheRef.current = cache;
        } else if (cache.batchCount < batches.length) {
          for (let i = cache.batchCount; i < batches.length; i++) {
            for (const existing of batches[i]) cache.deduper.isNew(existing);
          }
          cache.batchCount = batches.length;
        }

        const freshKeys = page.keys.filter(key => cache.deduper.isNew(key));
        dispatch({
          type: 'page',
          generation,
          keys: freshKeys,
          cursor: page.cursor,
          done: page.done,
          ...(page.restartedNodes ? { restartedNodes: page.restartedNodes } : {})
        });
      } catch (err) {
        settled = true;
        if (cancelled) return;
        const message = errorMessage(err);
        log.warn('scan page failed', { connectionId, database, generation, error: message });
        dispatch({ type: 'error', generation, message });
      }
    })();

    return () => {
      cancelled = true;
      if (!settled) cancelRedisRequest(connectionId, requestId);
    };
  }, [
    connectionId,
    database,
    generation,
    matchInput,
    typeFilter,
    batches,
    keyCount,
    cursor,
    target,
    status
  ]);

  const startScan = useCallback((next?: { matchInput?: string; typeFilter?: string }) => {
    dispatch({ type: 'start', ...next });
  }, []);

  const loadMore = useCallback(() => {
    dispatch({ type: 'loadMore' });
  }, []);

  const retry = useCallback(() => {
    dispatch({ type: 'retry' });
  }, []);

  return { state, startScan, loadMore, retry };
}

/**
 * Incrementally maintains a `KeyTreeState` from immutable scan batches without mutating inside the reducer.
 * Rebuilds cleanly when `generation` or `delimiter` changes.
 */
export function useIncrementalKeyTree(
  generation: number,
  batches: readonly (readonly RedisBytes[])[],
  delimiter: string
): KeyTreeState {
  const cacheRef = useRef<{
    generation: number;
    delimiter: string;
    batchCount: number;
    tree: KeyTreeState;
  } | null>(null);
  const [tree, setTree] = useState<KeyTreeState>(() => createKeyTree(delimiter));

  useEffect(() => {
    const prev = cacheRef.current;
    if (
      !prev ||
      prev.generation !== generation ||
      prev.delimiter !== delimiter ||
      prev.batchCount > batches.length
    ) {
      const nextTree = createKeyTree(delimiter);
      for (const batch of batches) appendKeysToTree(nextTree, batch);
      cacheRef.current = { generation, delimiter, batchCount: batches.length, tree: nextTree };
      setTree(nextTree);
      return;
    }
    if (prev.batchCount < batches.length) {
      for (let i = prev.batchCount; i < batches.length; i++) {
        appendKeysToTree(prev.tree, batches[i]);
      }
      prev.batchCount = batches.length;
      setTree({ ...prev.tree });
    }
  }, [generation, batches, delimiter]);

  return tree;
}

/**
 * Fetches `redis:key-types` only for viewport-rendered leaf keys reported by the virtualized tree,
 * batched per animation frame in chunks of at most `REDIS_KEY_TYPES_MAX`. Resets whenever `generation` changes.
 */
export function useRedisKeyTypes(
  connectionId: string,
  database: number,
  generation: number
): {
  keyTypes: Readonly<Record<string, string>>;
  reportVisibleKey: (key: RedisBytes) => void;
} {
  const [cache, setCache] = useState<{
    generation: number;
    types: Record<string, string>;
  }>({ generation, types: {} });

  const scopeRef = useRef<{
    generation: number;
    cached: Set<string>;
    inFlight: Set<string>;
    pending: Set<string>;
    activeRequests: Set<string>;
    frameId: number | null;
    mounted: boolean;
  }>({
    generation,
    cached: new Set(),
    inFlight: new Set(),
    pending: new Set(),
    activeRequests: new Set(),
    frameId: null,
    mounted: false
  });

  const flushRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const scope = {
      generation,
      cached: new Set<string>(),
      inFlight: new Set<string>(),
      pending: new Set<string>(),
      activeRequests: new Set<string>(),
      frameId: null as number | null,
      mounted: true
    };
    scopeRef.current = scope;

    const flush = () => {
      scope.frameId = null;
      if (!scope.mounted || scope.pending.size === 0) return;

      const batch: string[] = [];
      for (const bytes of scope.pending) {
        scope.pending.delete(bytes);
        if (scope.cached.has(bytes) || scope.inFlight.has(bytes)) continue;
        batch.push(bytes);
        if (batch.length >= REDIS_KEY_TYPES_MAX) break;
      }
      if (scope.pending.size > 0 && scope.mounted) {
        scope.frameId = window.requestAnimationFrame(flush);
      }
      if (batch.length === 0) return;

      const requestId = makeRequestId('types');
      scope.activeRequests.add(requestId);
      for (const b of batch) scope.inFlight.add(b);

      void (async () => {
        try {
          const result = await extensionInvoke('redis:key-types', {
            connectionId,
            database,
            keys: batch,
            requestId
          });
          scope.activeRequests.delete(requestId);
          for (const b of batch) {
            scope.inFlight.delete(b);
            scope.cached.add(b);
          }
          if (!scope.mounted || scopeRef.current !== scope) return;
          setCache(prev => {
            const base = prev.generation === generation ? prev.types : {};
            const next = { ...base };
            for (let i = 0; i < batch.length; i++) {
              const typeName = result[i];
              if (typeof typeName === 'string' && typeName !== '' && typeName !== 'none') {
                next[batch[i]] = typeName;
              }
            }
            return { generation, types: next };
          });
        } catch (err) {
          scope.activeRequests.delete(requestId);
          for (const b of batch) scope.inFlight.delete(b);
          if (scope.mounted && scopeRef.current === scope) {
            log.warn('key-types lookup failed', {
              connectionId,
              database,
              count: batch.length,
              error: errorMessage(err)
            });
          }
        }
      })();
    };

    flushRef.current = flush;

    return () => {
      scope.mounted = false;
      if (scope.frameId !== null) {
        window.cancelAnimationFrame(scope.frameId);
        scope.frameId = null;
      }
      for (const reqId of scope.activeRequests) {
        cancelRedisRequest(connectionId, reqId);
      }
      scope.activeRequests.clear();
      scope.inFlight.clear();
      scope.pending.clear();
    };
  }, [connectionId, database, generation]);

  const reportVisibleKey = useCallback((key: RedisBytes) => {
    const scope = scopeRef.current;
    if (!scope.mounted) return;
    if (scope.cached.has(key.bytes) || scope.inFlight.has(key.bytes)) return;
    scope.pending.add(key.bytes);
    if (scope.frameId === null) {
      scope.frameId = window.requestAnimationFrame(() => flushRef.current());
    }
  }, []);

  const keyTypes = useMemo(
    () => (cache.generation === generation ? cache.types : {}),
    [cache, generation]
  );

  return { keyTypes, reportVisibleKey };
}
