// ──────────────────────────────────────────────
// kube.store.ts — saved Kubernetes clusters, whether each is connected, and what discovery found
//
// Deliberately apart from connections.store (as ssh.store is): a cluster shares the local `connections`
// table but has no databases, schema or active database, and nothing that expects a DialectId may see
// one.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import type {
  KubeClusterConfig,
  KubeClusterDraft,
  KubeConnectResult,
  KubeReachability,
  KubeResourceInfo
} from '@ext/kubernetes/shared/types';
import { browsableResources } from '@ext/kubernetes/shared/kubeResources';
import { kubeApi } from './kube.api';
import { extensionIpcAvailable } from '@host/renderer/ipc';
import { forgetConnection } from '@host/renderer/recentConnections';
import { useKubeMetricsConfigStore } from './kubeMetricsConfig.store';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube');

export type KubeConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface KubeReachabilityInfo {
  ok: boolean;
  since: number;
  error?: string;
}

export interface KubeConnectionInfo {
  state: KubeConnectionState;
  /** Why it is in `error`, or what is waiting (a credential plugin to approve). */
  message?: string;
  /** The server's version, once connected: `v1.30.4-eks-1234`. */
  serverVersion?: string;
  pendingExec?: KubeConnectResult['pendingExec'];
  reachable?: KubeReachabilityInfo;
}

/** True when cluster reachability is unknown (absent) or explicitly ok. */
export function isClusterReachable(connection?: KubeConnectionInfo): boolean {
  return connection?.reachable?.ok !== false;
}

interface KubeStore {
  clusters: KubeClusterConfig[];
  loaded: boolean;
  /** By cluster id. Absent means not connected. */
  connections: Record<string, KubeConnectionInfo>;
  /** What each connected cluster serves, in tree order, by cluster id. */
  resources: Record<string, KubeResourceInfo[]>;
  /**
   * The namespace each cluster is scoped to. `null` is a choice too — "all namespaces" — and survives a restart
   * (JSON drops `undefined`, which would silently bring the cluster's default namespace back). A cluster with no
   * entry follows its own default.
   */
  scope: Record<string, string | null>;

  load: () => Promise<void>;
  add: (draft: KubeClusterDraft) => Promise<KubeClusterConfig>;
  update: (draft: KubeClusterDraft & { id: string }) => Promise<KubeClusterConfig>;
  remove: (id: string) => Promise<void>;
  connect: (id: string) => Promise<KubeConnectResult>;
  disconnect: (id: string) => Promise<void>;
  setReachability: (state: KubeReachability) => void;
  /** Discovery for a connected cluster (cached in the worker, and here). */
  loadResources: (id: string, refresh?: boolean) => Promise<KubeResourceInfo[]>;
  /** Read the cluster again: what it serves, and the names that search finds. */
  refresh: (id: string) => Promise<void>;
  setScope: (id: string, namespace: string | undefined) => void;
}

const SCOPE_KEY = 'darang.kube.scope';

function readScopes(): Record<string, string | null> {
  try {
    return JSON.parse(localStorage.getItem(SCOPE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveScopes(scope: Record<string, string | null>): void {
  try {
    localStorage.setItem(SCOPE_KEY, JSON.stringify(scope));
  } catch {
    // storage unavailable: the scope lasts for this session
  }
}

export const useKubeStore = create<KubeStore>((set, get) => ({
  clusters: [],
  loaded: false,
  connections: {},
  resources: {},
  scope: typeof localStorage === 'undefined' ? {} : readScopes(),

  load: async () => {
    // No extension bridge, which carries the `kube:` channels (unit tests, a preload from an older build): nothing to load.
    if (!extensionIpcAvailable()) return;
    try {
      const clusters = await kubeApi.list();
      set({ clusters: [...clusters].sort((a, b) => a.name.localeCompare(b.name)), loaded: true });
    } catch (err) {
      // Signed out, or the list could not be read: show nothing rather than clusters belonging
      // to whoever was signed in before.
      log.error('Failed to load clusters', err);
      set({ clusters: [], loaded: true });
    }
  },

  add: async draft => {
    const saved = await kubeApi.add(draft);
    await get().load();
    return saved;
  },

  update: async draft => {
    const saved = await kubeApi.update(draft);
    // New credentials mean a new worker: whatever was connected is not any more.
    if (draft.import && get().connections[draft.id]) await get().disconnect(draft.id);
    await get().load();
    return saved;
  },

  remove: async id => {
    await kubeApi.remove(id);
    forgetConnection(id);
    useKubeMetricsConfigStore.getState().forget(id);
    set(s => {
      const connections = { ...s.connections };
      const resources = { ...s.resources };
      const scope = { ...s.scope };
      delete connections[id];
      delete resources[id];
      // A new cluster must not start in the namespace this one was left in.
      delete scope[id];
      saveScopes(scope);
      return { connections, resources, scope };
    });
    await get().load();
  },

  connect: async id => {
    set(s => ({ connections: { ...s.connections, [id]: { state: 'connecting' } } }));
    try {
      const result = await kubeApi.connect(id);
      const failed = result.steps.find(step => step.state === 'error');
      // Closed or removed while it was connecting: the answer is for something that is no longer there.
      if (get().connections[id]?.state !== 'connecting') return result;
      set(s => ({
        connections: {
          ...s.connections,
          [id]: result.ok
            ? { state: 'connected', serverVersion: result.serverVersion }
            : {
                state: result.pendingExec ? 'disconnected' : 'error',
                message: result.pendingExec
                  ? 'Waiting for you to approve its credential plugin.'
                  : (failed?.detail ?? 'Could not connect.'),
                pendingExec: result.pendingExec
              }
        }
      }));
      if (result.ok) {
        if (typeof kubeApi?.reachabilityGet === 'function') {
          void bestEffort(
            kubeApi.reachabilityGet(id).then(r => {
              if (r) get().setReachability(r);
            }),
            'read cluster reachability',
            log
          );
        }
        void bestEffort(get().loadResources(id), 'load cluster resources', log);
      }
      return result;
    } catch (err) {
      set(s => ({
        connections: { ...s.connections, [id]: { state: 'error', message: errorMessage(err) } }
      }));
      throw err;
    }
  },

  disconnect: async id => {
    // First, so a connect that starts while the worker is still closing is not undone by this finishing.
    set(s => {
      const connections = { ...s.connections };
      delete connections[id];
      return { connections };
    });
    await bestEffort(kubeApi.disconnect(id), 'disconnect cluster worker', log);
  },

  setReachability: state => {
    set(s => {
      const existing = s.connections[state.id];
      if (!existing) return s;
      return {
        connections: {
          ...s.connections,
          [state.id]: {
            ...existing,
            reachable: {
              ok: state.ok,
              since: state.since,
              ...(state.error ? { error: state.error } : {})
            }
          }
        }
      };
    });
  },

  loadResources: async (id, refresh) => {
    const found = await kubeApi.discover(id, refresh);
    const resources = browsableResources(found);
    set(s => {
      // Removed while it was reading: do not bring it back.
      if (!s.clusters.some(c => c.id === id)) return s;
      return {
        resources: { ...s.resources, [id]: resources },
        // A read that worked means the worker is up, even if nobody called `connect`.
        connections:
          s.connections[id]?.state === 'connected'
            ? s.connections
            : { ...s.connections, [id]: { state: 'connected' } }
      };
    });
    return resources;
  },

  refresh: async id => {
    await get().loadResources(id, true);
    // The search index is only read when it is old; without this, an object created since is not found until it is.
    await bestEffort(kubeApi.indexRun(id), 'refresh cluster search index', log);
  },

  setScope: (id, namespace) => {
    set(s => {
      const scope = { ...s.scope, [id]: namespace ?? null };
      saveScopes(scope);
      return { scope };
    });
  }
}));

/** A cluster's namespace: the one the user picked, else the one it opens on, else everything. */
export function scopeOf(
  cluster: Pick<KubeClusterConfig, 'id' | 'defaultNamespace'> | undefined,
  scope: Record<string, string | null>
): string | undefined {
  if (!cluster) return undefined;
  return cluster.id in scope ? (scope[cluster.id] ?? undefined) : cluster.defaultNamespace;
}

let reachabilityUnsub: (() => void) | undefined;
let reachabilitySubscribers = 0;

/**
 * Subscribes to cluster reachability events from the main process. Every caller gets its own unsubscribe; the one
 * IPC listener is added for the first and removed after the last (safe under React StrictMode double mounts).
 */
export function subscribeReachability(): () => void {
  if (typeof kubeApi?.onReachability !== 'function') return () => {};
  reachabilitySubscribers += 1;
  if (!reachabilityUnsub) {
    reachabilityUnsub = kubeApi.onReachability(state => {
      useKubeStore.getState().setReachability(state);
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reachabilitySubscribers -= 1;
    if (reachabilitySubscribers <= 0) {
      reachabilitySubscribers = 0;
      reachabilityUnsub?.();
      reachabilityUnsub = undefined;
    }
  };
}
