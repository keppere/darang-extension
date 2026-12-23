import { create } from 'zustand';
import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { kubeApi } from './kube.api';
import { groupApplications } from './applications';
import {
  kindKey,
  pageRowKey,
  type ApplicationsContents,
  type KindContents,
  type TreeApplication
} from './kubeTree';
import { errorMessage } from '@shared/utils/errors';

/** How many objects of a kind the tree loads; the kind's own list tab pages through the rest. */
const TREE_PAGE = 200;

interface ClusterTree {
  expanded: string[];
  contents: Record<string, KindContents>;
  /** The applications, read when the Applications row is first opened. */
  applications?: ApplicationsContents;
  /** The kinds that were loaded, by `kindKey`, so a change can have them listed again. */
  kinds: Record<string, KubeResourceInfo>;
  /** The namespace the contents were listed in; a different one makes them stale. */
  scope: string | undefined;
}

interface KubeTreeStore {
  byCluster: Record<string, ClusterTree | undefined>;
  toggle: (clusterId: string, rowKey: string, kind?: KubeResourceInfo, scope?: string) => void;
  expand: (clusterId: string, rowKey: string, kind?: KubeResourceInfo, scope?: string) => void;
  collapse: (clusterId: string, rowKey: string) => void;
  /** Close every open folder and kind. What was loaded stays, so opening one again is instant. */
  collapseAll: (clusterId: string) => void;
  /** Load a kind again (a refresh), or for the first time. */
  load: (
    clusterId: string,
    kind: KubeResourceInfo,
    scope: string | undefined,
    /** A reload of what is already shown keeps the rows on screen until the new ones arrive. */
    quiet?: boolean
  ) => Promise<void>;
  /** Read the applications again (or for the first time): the workloads, grouped. */
  loadApplications: (
    clusterId: string,
    scope: string | undefined,
    quiet?: boolean
  ) => Promise<void>;
  /** A change was made to the cluster: the kinds the tree has loaded may now list other objects. */
  reloadLoaded: (clusterId: string) => void;
  /** The namespace changed: what was listed is for another scope. Reload what is open. */
  rescope: (clusterId: string, kinds: KubeResourceInfo[], scope: string | undefined) => void;
  forget: (clusterId: string) => void;
}

const APPLICATIONS_KEY = pageRowKey('applications');
const WORKLOADS = [
  { kind: 'Deployment', resource: 'deployments' },
  { kind: 'StatefulSet', resource: 'statefulsets' },
  { kind: 'DaemonSet', resource: 'daemonsets' }
] as const;
/** More than the tree shows of any kind: an application is made of whole workloads. */
const WORKLOAD_PAGE = 500;

const EMPTY: ClusterTree = { expanded: [], contents: {}, kinds: {}, scope: undefined };

/** Only the newest request for a kind may land: a slow answer for an old scope must not overwrite a new one. */
const latest = new Map<string, number>();

export const useKubeTreeStore = create<KubeTreeStore>((set, get) => {
  const patch = (clusterId: string, change: (tree: ClusterTree) => Partial<ClusterTree>) =>
    set(s => {
      const tree = s.byCluster[clusterId] ?? EMPTY;
      return { byCluster: { ...s.byCluster, [clusterId]: { ...tree, ...change(tree) } } };
    });

  const store: KubeTreeStore = {
    byCluster: {},

    expand: (clusterId, rowKey, kind, scope) => {
      patch(clusterId, tree => ({
        expanded: tree.expanded.includes(rowKey) ? tree.expanded : [...tree.expanded, rowKey]
      }));
      if (kind && get().byCluster[clusterId]?.contents[kindKey(kind)] === undefined) {
        void store.load(clusterId, kind, scope);
      }
      if (rowKey === APPLICATIONS_KEY && get().byCluster[clusterId]?.applications === undefined) {
        void store.loadApplications(clusterId, scope);
      }
    },

    collapse: (clusterId, rowKey) =>
      patch(clusterId, tree => ({ expanded: tree.expanded.filter(k => k !== rowKey) })),

    collapseAll: clusterId => patch(clusterId, () => ({ expanded: [] })),

    toggle: (clusterId, rowKey, kind, scope) => {
      const open = get().byCluster[clusterId]?.expanded.includes(rowKey);
      if (open) store.collapse(clusterId, rowKey);
      else store.expand(clusterId, rowKey, kind, scope);
    },

    load: async (clusterId, kind, scope, quiet) => {
      const key = `${clusterId}:${kindKey(kind)}`;
      const mine = (latest.get(key) ?? 0) + 1;
      latest.set(key, mine);
      patch(clusterId, tree => ({
        scope,
        kinds: { ...tree.kinds, [kindKey(kind)]: kind },
        ...(quiet
          ? {}
          : { contents: { ...tree.contents, [kindKey(kind)]: { status: 'loading' as const } } })
      }));
      try {
        const table = await kubeApi.listResources({
          id: clusterId,
          key: { group: kind.group, version: kind.version, resource: kind.resource },
          namespace: kind.namespaced ? scope : undefined,
          limit: TREE_PAGE
        });
        if (latest.get(key) !== mine) return;
        patch(clusterId, tree => ({
          contents: { ...tree.contents, [kindKey(kind)]: { status: 'ready', table } }
        }));
      } catch (err) {
        if (latest.get(key) !== mine) return;
        patch(clusterId, tree => ({
          contents: {
            ...tree.contents,
            [kindKey(kind)]: { status: 'error', error: errorMessage(err) }
          }
        }));
      }
    },

    loadApplications: async (clusterId, scope, quiet) => {
      const key = `${clusterId}:applications`;
      const mine = (latest.get(key) ?? 0) + 1;
      latest.set(key, mine);
      if (!quiet) patch(clusterId, () => ({ scope, applications: { status: 'loading' } }));
      const read = await Promise.allSettled(
        WORKLOADS.map(w =>
          kubeApi.listResources({
            id: clusterId,
            key: { group: 'apps', version: 'v1', resource: w.resource },
            namespace: scope,
            limit: WORKLOAD_PAGE,
            withObjects: true
          })
        )
      );
      if (latest.get(key) !== mine) return;
      const items: Array<Record<string, unknown>> = [];
      read.forEach((result, i) => {
        if (result.status === 'fulfilled') {
          for (const obj of result.value.objects ?? [])
            items.push({ kind: WORKLOADS[i].kind, ...obj });
        }
      });
      const failed = read.find(r => r.status === 'rejected');
      const applications: ApplicationsContents =
        failed && items.length === 0
          ? { status: 'error', error: ((failed as PromiseRejectedResult).reason as Error).message }
          : {
              status: 'ready',
              apps: groupApplications(items).map((g): TreeApplication => ({
                key: g.key,
                instance: g.instance,
                application: g.application,
                namespace: g.namespace,
                managedBy: g.managedBy,
                version: g.version,
                workloads: g.workloads,
                ready: g.ready,
                status: g.status,
                labelSelector: g.labelSelector
              }))
            };
      patch(clusterId, () => ({ applications }));
    },

    reloadLoaded: clusterId => {
      const tree = get().byCluster[clusterId];
      if (!tree) return;
      for (const [key, kind] of Object.entries(tree.kinds)) {
        // One still loading may have been read before the change: ask again, and the newest answer wins.
        if (tree.contents[key]) void store.load(clusterId, kind, tree.scope, true);
      }
      if (tree.applications) void store.loadApplications(clusterId, tree.scope, true);
    },

    rescope: (clusterId, kinds, scope) => {
      const tree = get().byCluster[clusterId];
      if (!tree || tree.scope === scope) return;
      patch(clusterId, () => ({ contents: {}, applications: undefined, scope }));
      if (tree.expanded.includes(APPLICATIONS_KEY)) void store.loadApplications(clusterId, scope);
      for (const kind of kinds) {
        if (tree.expanded.includes(`k:${kindKey(kind)}`)) void store.load(clusterId, kind, scope);
      }
    },

    forget: clusterId =>
      set(s => {
        const byCluster = { ...s.byCluster };
        delete byCluster[clusterId];
        return { byCluster };
      })
  };
  return store;
});
