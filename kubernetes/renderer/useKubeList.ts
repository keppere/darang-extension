import { useCallback, useEffect, useRef, useState } from 'react';
import { kubeApi } from './kube.api';
import { useKubeStore } from './kube.store';
import { appendPage, applyWatchEvents, fromTable, retryDelay, type ListData } from './listRows';
import type { KubeResourceInfo, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';
import { isLastingRefusal } from '@ext/kubernetes/shared/kubeErrorText';

const log = rootLog.child('kube-list');

const PAGE = 500;

export interface UseKubeListOptions {
  clusterId: string;
  key?: Pick<KubeResourceInfo, 'group' | 'version' | 'resource'>;
  namespace?: string;
  withObjects?: boolean;
  labelSelector?: string;
  fieldSelector?: string;
  enabled?: boolean;
}

export interface UseKubeListResult {
  list: ListData | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  live: boolean;
  retrying: boolean;
  loadMore: () => Promise<void>;
  refresh: () => void;
}

/**
 * List resources of one kind and keep them current with a live watch.
 * Handles pagination (loadMore), automatic reconnection with exponential backoff on watch end,
 * resync signals, stale-result dropping via generation counter, and React StrictMode safety.
 */
export function useKubeList({
  clusterId,
  key,
  namespace,
  withObjects,
  labelSelector,
  fieldSelector,
  enabled = true
}: UseKubeListOptions): UseKubeListResult {
  const [list, setList] = useState<ListData | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [reloadIndex, setReloadIndex] = useState(0);

  const watchId = useRef<string>('');
  const attempts = useRef(0);
  const resyncs = useRef<number[]>([]);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const loadingMoreRef = useRef(false);
  const listRef = useRef<ListData | null>(null);
  useEffect(() => {
    listRef.current = list;
  }, [list]);

  const group = key?.group;
  const version = key?.version;
  const resource = key?.resource;
  const isActive = enabled && !!clusterId && !!resource;
  const identity = isActive
    ? `${clusterId}:${group}/${version}/${resource}:${namespace ?? ''}:${withObjects ? '1' : '0'}:${labelSelector ?? ''}:${fieldSelector ?? ''}`
    : '';
  // Each run of the effect below (a new list, or the same one read again) starts from here, in the same render, so no frame shows the
  // previous run's flags: a different list drops what was loaded, an inactive one drops everything.
  const runKey = `${identity}#${reloadIndex}`;
  const [startedRun, setStartedRun] = useState({ identity: '', runKey: '' });
  if (startedRun.runKey !== runKey) {
    setStartedRun({ identity, runKey });
    if (startedRun.identity !== identity) setList(null);
    setLoading(isActive);
    setLive(false);
    if (!isActive) {
      setRetrying(false);
      setError('');
    }
  }

  const refresh = useCallback(() => {
    attempts.current = 0;
    setError('');
    setReloadIndex(n => n + 1);
  }, []);

  useEffect(() => {
    // Every run, active or not, outdates what an earlier run or a `loadMore` has in flight.
    const mine = ++generation.current;
    if (!isActive || group === undefined || version === undefined || !resource) return;

    let current = true;
    let started = '';
    watchId.current = '';

    const retryLater = () => {
      clearTimeout(retryTimer.current);
      const delay = retryDelay(attempts.current);
      if (delay === null) {
        setRetrying(false);
        return;
      }
      attempts.current += 1;
      setRetrying(true);
      retryTimer.current = setTimeout(() => {
        if (current) setReloadIndex(n => n + 1);
      }, delay);
    };

    const apiKey = { group, version, resource };

    (async () => {
      try {
        const table = await kubeApi.listResources({
          id: clusterId,
          key: apiKey,
          namespace,
          limit: PAGE,
          withObjects: !!withObjects,
          ...(labelSelector ? { labelSelector } : {}),
          ...(fieldSelector ? { fieldSelector } : {})
        });

        if (!current || mine !== generation.current) return;
        const initialList = fromTable(table);
        setList(initialList);
        setLoading(false);

        const { watchId: id } = await kubeApi.watchStart({
          id: clusterId,
          key: apiKey,
          namespace,
          resourceVersion: table.resourceVersion,
          withObject: !!table.objects,
          ...(labelSelector ? { labelSelector } : {}),
          ...(fieldSelector ? { fieldSelector } : {})
        });

        if (!current || mine !== generation.current) {
          void bestEffort(kubeApi.watchStop(clusterId, id), 'stop overtaken watch', log);
          return;
        }

        started = id;
        watchId.current = id;
        attempts.current = 0;
        setRetrying(false);
        setError('');
        setLive(true);
      } catch (err) {
        if (!current || mine !== generation.current) return;
        const message = errorMessage(err);
        setError(message);
        setLoading(false);
        if (isLastingRefusal(message)) setRetrying(false);
        else retryLater();
      }
    })();

    const stop = kubeApi.onWatchBatch((batch: KubeWatchBatch) => {
      if (
        !current ||
        mine !== generation.current ||
        batch.id !== clusterId ||
        batch.watchId !== watchId.current
      ) {
        return;
      }

      if (batch.kind === 'events') {
        setList(l => (l ? applyWatchEvents(l, batch.events) : l));
      } else {
        setLive(false);
        if (batch.kind === 'ended') {
          setError(batch.reason);
          retryLater();
        }
        if (batch.kind === 'resync') {
          const now = Date.now();
          resyncs.current = [...resyncs.current.filter(t => now - t < 30_000), now];
          if (resyncs.current.length > 3) {
            setError('The cluster keeps restarting this list. Use Refresh to try again.');
          } else {
            setReloadIndex(n => n + 1);
          }
        }
      }
    });

    return () => {
      current = false;
      watchId.current = '';
      clearTimeout(retryTimer.current);
      stop();
      if (started) {
        void bestEffort(kubeApi.watchStop(clusterId, started), 'stop watch', log);
      }
    };
  }, [
    isActive,
    clusterId,
    group,
    version,
    resource,
    namespace,
    withObjects,
    labelSelector,
    fieldSelector,
    reloadIndex
  ]);

  const loadMore = useCallback(async () => {
    const currentList = listRef.current;
    if (
      !enabled ||
      !clusterId ||
      group === undefined ||
      version === undefined ||
      !resource ||
      !currentList?.continue ||
      loadingMoreRef.current
    ) {
      return;
    }

    const mine = generation.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const apiKey = { group, version, resource };
      const page = await kubeApi.listResources({
        id: clusterId,
        key: apiKey,
        namespace,
        limit: PAGE,
        continue: currentList.continue,
        withObjects: !!withObjects,
        ...(labelSelector ? { labelSelector } : {}),
        ...(fieldSelector ? { fieldSelector } : {})
      });

      if (!enabled || mine !== generation.current) return;
      setList(l => (l ? appendPage(l, page) : l));
    } catch (err) {
      if (mine !== generation.current) return;
      setError(errorMessage(err));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [
    clusterId,
    enabled,
    fieldSelector,
    group,
    resource,
    version,
    labelSelector,
    namespace,
    withObjects
  ]);

  const reachable = useKubeStore(s =>
    clusterId ? s.connections[clusterId]?.reachable : undefined
  );
  const isReachable = reachable?.ok !== false;

  return {
    list,
    loading,
    loadingMore,
    error,
    live: isReachable ? live : false,
    retrying: isReachable ? retrying : false,
    loadMore,
    refresh
  };
}
