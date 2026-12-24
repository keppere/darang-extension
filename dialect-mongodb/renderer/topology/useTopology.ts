import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import type { MongoShardDataResult, MongoTopology } from '@ext/dialect-mongodb/shared/topologyOps';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';

function subscribeToVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

const isWindowVisible = () => document.visibilityState !== 'hidden';

export const useIsWindowVisible = () =>
  useSyncExternalStore(subscribeToVisibility, isWindowVisible);

export interface TopologyReading {
  /** The last answer, also while it is read again and after a read that failed. */
  readonly topology?: MongoTopology;
  readonly readAtMs?: number;
  readonly error?: string;
  readonly isConnected: boolean;
  readonly isLoading: boolean;
  readonly reload: () => void;
}

interface Answer {
  readonly request: number;
  readonly endedAtMs: number;
  readonly topology?: MongoTopology;
  readonly readAtMs?: number;
  readonly error?: string;
}

/** Reads the topology when the tab opens and on `reload`, and every `refreshSecs` while somebody can see the tab. */
export function useTopology(
  connectionId: string,
  { isActive, refreshSecs }: { readonly isActive: boolean; readonly refreshSecs?: number }
): TopologyReading {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const isVisible = useIsWindowVisible();
  const [request, setRequest] = useState(0);
  const [answer, setAnswer] = useState<Answer>();
  const isLoading = isConnected && answer?.request !== request;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    callMongo(connectionId, 'mongo.topology', {}, { signal }).then(
      topology => {
        if (signal.aborted) return;
        const now = Date.now();
        setAnswer({ request, endedAtMs: now, topology, readAtMs: now });
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setAnswer(previous => ({
          ...previous,
          request,
          endedAtMs: Date.now(),
          error: errorMessage(err)
        }));
      }
    );
    return () => controller.abort();
  }, [isLoading, request, connectionId]);

  const reload = useCallback(() => setRequest(previous => previous + 1), []);

  const endedAtMs = answer?.endedAtMs;
  const isWaiting = isConnected && !isLoading && isActive && isVisible;
  useEffect(() => {
    if (!isWaiting || !refreshSecs || endedAtMs === undefined) return;
    // Counted from the last read: a tab that comes back after a while is read at once.
    const waitMs = Math.max(0, endedAtMs + refreshSecs * 1000 - Date.now());
    const timer = setTimeout(reload, waitMs);
    return () => clearTimeout(timer);
  }, [isWaiting, refreshSecs, endedAtMs, reload]);

  return {
    topology: answer?.topology,
    readAtMs: answer?.readAtMs,
    error: answer?.error,
    isConnected,
    isLoading,
    reload
  };
}

type MeasuredCollection = MongoShardDataResult['collections'][number];

export interface ShardDataReading {
  dataOf(target: MongoCollectionTarget): MeasuredCollection | undefined;
  readonly error?: string;
  readonly isLoading: boolean;
}

const nameOf = ({ database, collection }: MongoCollectionTarget) => `${database}.${collection}`;

/** The data of these collections on each shard, read again with every new list. The last sizes stay meanwhile. */
export function useShardData(
  connectionId: string,
  collections: readonly MongoCollectionTarget[]
): ShardDataReading {
  const [answer, setAnswer] = useState<{
    collections: readonly MongoCollectionTarget[];
    data: ReadonlyMap<string, MeasuredCollection>;
    error?: string;
  }>();
  const isLoading = collections.length > 0 && answer?.collections !== collections;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const targets = collections.map(({ database, collection }) => ({ database, collection }));
    callMongo(connectionId, 'mongo.shardData', { collections: targets }, { signal }).then(
      result => {
        if (signal.aborted) return;
        const data = new Map(targets.map((to, index) => [nameOf(to), result.collections[index]]));
        setAnswer({ collections, data });
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setAnswer(previous => ({
          collections,
          data: previous?.data ?? new Map(),
          error: errorMessage(err)
        }));
      }
    );
    return () => controller.abort();
  }, [isLoading, collections, connectionId]);

  return useMemo(
    () => ({
      dataOf: target => answer?.data.get(nameOf(target)),
      error: answer?.error,
      isLoading
    }),
    [answer, isLoading]
  );
}
