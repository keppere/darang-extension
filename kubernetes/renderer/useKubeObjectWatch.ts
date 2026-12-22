import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { kubeApi } from './kube.api';
import { useKubeStore } from './kube.store';
import { retryDelay } from './listRows';
import {
  forgetCachedObject,
  objectCacheKey,
  readCachedObject,
  rememberObject
} from './objectViewCache';
import type { KubeObjectRef, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-watch');

export interface KubeObjectWatchResult {
  object: Record<string, unknown> | null;
  live: boolean;
  reconnecting: boolean;
  deleted: boolean;
  loading: boolean;
  error: string;
  reload: () => Promise<void>;
}

/**
 * The API server's own NotFound text: `<resource> "<name>" not found` (the status and reason do not cross the IPC; the text is the server's
 * standard one, and the name keeps another object's failure from matching).
 */
function isNotFound(message: unknown, name: string): boolean {
  return typeof message === 'string' && message.includes(`"${name}" not found`);
}

/**
 * Follow a single Kubernetes object in real time: one initial read as JSON, then a watch on that object
 * by name (`withObject: true`), updating when the object is modified and marking it deleted when gone.
 * Automatically reconnects with exponential backoff if the watch drops or ends.
 *
 * A page that was unmounted (a tab that went cold) starts from the last object it had (`objectViewCache`), with `loading` set until the
 * fresh read lands, so it draws at once instead of empty.
 */
export function useKubeObjectWatch(
  clusterId: string,
  ref: KubeObjectRef | undefined
): KubeObjectWatchResult {
  const isActive = !!clusterId && !!ref?.name;
  const cacheKey = ref?.name ? objectCacheKey(clusterId, ref) : '';
  const [object, setObject] = useState<Record<string, unknown> | null>(() =>
    cacheKey ? (readCachedObject(cacheKey)?.object ?? null) : null
  );
  const [live, setLive] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  // A read starts as soon as the page mounts, so it is loading from its first render (what the page shows meanwhile is the remembered object).
  const [loading, setLoading] = useState(isActive);
  const [error, setError] = useState('');
  const [reloadIndex, setReloadIndex] = useState(0);

  const watchId = useRef<string>('');
  const attempts = useRef(0);
  const resyncs = useRef<number[]>([]);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(0);
  const latestRef = useEffectEvent(() => ref);

  // Each run of the effect below (another object, or the same one read again) starts from here, in the same render, so no frame shows the
  // previous run's flags. A different object than the one on screen starts from what is remembered of it (or nothing); the same one keeps
  // what it has. `shownKey` is the cache key of the object `object` is.
  const runKey = `${isActive ? cacheKey : ''}#${reloadIndex}`;
  const [startedRun, setStartedRun] = useState({ runKey, shownKey: cacheKey });
  if (startedRun.runKey !== runKey) {
    if (isActive) {
      setStartedRun({ runKey, shownKey: cacheKey });
      setObject(
        readCachedObject(cacheKey)?.object ?? (startedRun.shownKey === cacheKey ? object : null)
      );
      setLoading(true);
      setLive(false);
    } else {
      setStartedRun({ runKey, shownKey: startedRun.shownKey });
      setObject(null);
      setLive(false);
      setReconnecting(false);
      setDeleted(false);
      setLoading(false);
      setError('');
    }
  }

  const reload = useCallback(async () => {
    attempts.current = 0;
    setReloadIndex(n => n + 1);
  }, []);

  useEffect(() => {
    // Every run, active or not, outdates what an earlier run has in flight.
    const mine = ++latest.current;
    const ref = latestRef();
    if (!clusterId || !ref?.name) return;

    let current = true;
    let started = '';
    watchId.current = '';
    const key = objectCacheKey(clusterId, ref);

    const retryLater = () => {
      clearTimeout(retryTimer.current);
      const delay = retryDelay(attempts.current);
      if (delay === null) {
        setReconnecting(false);
        return;
      }
      attempts.current += 1;
      setReconnecting(true);
      retryTimer.current = setTimeout(() => {
        if (current) setReloadIndex(n => n + 1);
      }, delay);
    };

    const watchKey = { group: ref.group, version: ref.version, resource: ref.resource };

    (async () => {
      try {
        const jsonStr = await kubeApi.object({ id: clusterId, ref, format: 'json' });
        if (!current || mine !== latest.current) return;
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        setObject(parsed);
        rememberObject(key, parsed);
        setDeleted(false);
        setLoading(false);
        setError('');

        const { watchId: id } = await kubeApi.watchStart({
          id: clusterId,
          key: watchKey,
          namespace: ref.namespace,
          name: ref.name,
          withObject: true
          // No resourceVersion on purpose: the object's own version can be older than what the cluster still
          // keeps (k3s compacts quickly) and the watch would end with 410 at once. Without one the server first
          // replays the object as it is now, then follows it, so nothing is missed between the read and the watch.
        });

        if (!current || mine !== latest.current) {
          void bestEffort(kubeApi.watchStop(clusterId, id), 'stop overtaken watch', log);
          return;
        }

        started = id;
        watchId.current = id;
        attempts.current = 0;
        setReconnecting(false);
        setError('');
        setLive(true);
      } catch (err) {
        if (!current || mine !== latest.current) return;
        const message = errorMessage(err);
        // The cluster has no such object (a pod its controller replaced, one deleted elsewhere): that is an answer, not a connection
        // that failed, so the page says it is gone instead of asking again every few seconds. Refresh reads it again.
        if (isNotFound(message, ref.name)) {
          setLive(false);
          setDeleted(true);
          setError('');
          setReconnecting(false);
          setLoading(false);
          forgetCachedObject(key);
          return;
        }
        setError(message);
        setLoading(false);
        retryLater();
      }
    })();

    const stop = kubeApi.onWatchBatch((batch: KubeWatchBatch) => {
      if (
        !current ||
        mine !== latest.current ||
        batch.id !== clusterId ||
        batch.watchId !== watchId.current
      ) {
        return;
      }

      if (batch.kind === 'events') {
        for (const event of batch.events) {
          if (event.ref.name !== ref.name) continue;
          if (event.type === 'DELETED') {
            setDeleted(true);
            forgetCachedObject(key);
          } else if (event.type === 'MODIFIED' || event.type === 'ADDED') {
            if (event.object) {
              setObject(event.object);
              rememberObject(key, event.object);
            }
            setDeleted(false);
          }
        }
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
            setError('The cluster keeps restarting this watch. Use Refresh to try again.');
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
    // The cache key is the object's identity: `ref` itself is a new object on every render.
  }, [clusterId, cacheKey, reloadIndex]);

  const reachable = useKubeStore(s =>
    clusterId ? s.connections[clusterId]?.reachable : undefined
  );
  const isReachable = reachable?.ok !== false;

  return {
    object,
    live: isReachable ? live : false,
    reconnecting: isReachable ? reconnecting : false,
    deleted,
    loading,
    error,
    reload
  };
}
