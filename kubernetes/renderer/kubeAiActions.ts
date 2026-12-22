import type { KubeObjectRef, KubeResourceInfo } from '@ext/kubernetes/shared/types';
import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { pushRecentConnectionId } from '@host/renderer/recentConnections';
import type { OpenKubeAction } from '../shared/ai';
import { useKubeStore } from './kube.store';
import { ensureKubeResourcesTab } from './kubeTabs';
import { connectKubeCluster, openKubeOverviewTab } from './openKubeCluster';
import { openKubeKind, openKubeLogs, openKubeObject } from './openKubeObject';
import {
  openKubeApplications,
  openKubeCreate,
  openKubeForwards,
  openKubeHelm,
  openKubeKubectl,
  openKubeRbac,
  openKubeTerminal
} from './openKubeTool';

/** The kind a model names (`pods`, `Pod`, `deploy`, `svc`) among the cluster's discovered resources. */
async function findKubeKind(
  clusterId: string,
  query: string,
  group?: string
): Promise<KubeResourceInfo> {
  const kube = useKubeStore.getState();
  const resources = kube.resources[clusterId] ?? (await kube.loadResources(clusterId));
  const q = query.trim().toLowerCase();
  const matches = resources.filter(
    r =>
      r.resource.toLowerCase() === q ||
      r.singular.toLowerCase() === q ||
      r.kind.toLowerCase() === q ||
      r.shortNames.some(s => s.toLowerCase() === q)
  );
  const info = (group !== undefined ? matches.filter(r => r.group === group) : matches)[0];
  if (!info) {
    throw new Error(
      `This cluster has no resource kind "${query}"${group ? ` in group "${group}"` : ''}.`
    );
  }
  return info;
}

function refOf(info: KubeResourceInfo, action: OpenKubeAction): KubeObjectRef {
  const name = action.name?.trim();
  if (!name) throw new Error('Say the name of the object.');
  const namespace = action.namespace?.trim();
  if (info.namespaced && !namespace) {
    throw new Error(`${info.kind} is namespaced: say which namespace.`);
  }
  return {
    group: info.group,
    version: info.version,
    resource: info.resource,
    kind: info.kind,
    name,
    ...(info.namespaced && namespace ? { namespace } : {})
  };
}

async function openPage(action: OpenKubeAction): Promise<string> {
  const { clusterId } = action;
  const isOffered = useKubeStore
    .getState()
    .clusters.some(c => c.id === clusterId && isInSelectedWorkspace(c.projects));
  if (!isOffered) throw new Error(`Kubernetes cluster "${clusterId}" was not found.`);
  // Connecting may ask the user (a credential plugin) or say why it cannot; either way they see it.
  if (!(await connectKubeCluster(clusterId))) {
    throw new Error('The cluster could not be connected, so the page was not opened.');
  }
  ensureKubeResourcesTab(clusterId);
  pushRecentConnectionId(clusterId);

  switch (action.page) {
    case 'overview':
      return openKubeOverviewTab(clusterId);
    case 'list':
      return openKubeKind(
        clusterId,
        await findKubeKind(clusterId, action.resource ?? '', action.group)
      );
    case 'object': {
      const info = await findKubeKind(clusterId, action.resource ?? '', action.group);
      return openKubeObject(clusterId, refOf(info, action), action.view);
    }
    case 'logs': {
      const pod = await findKubeKind(clusterId, 'pods', '');
      return openKubeLogs(clusterId, refOf(pod, action), action.container?.trim() || undefined);
    }
    case 'tool': {
      const namespace = action.namespace?.trim() || undefined;
      switch (action.tool) {
        case 'rbac':
          return openKubeRbac(clusterId, namespace);
        case 'forwards':
          return openKubeForwards(clusterId);
        case 'helm':
          return openKubeHelm(clusterId);
        case 'applications':
          return openKubeApplications(clusterId);
        case 'kubectl':
          return openKubeKubectl(clusterId);
        // Opened as a page only: no command is typed into it.
        case 'terminal':
          return openKubeTerminal(clusterId);
        case 'create':
          return openKubeCreate(clusterId, namespace);
        default:
          throw new Error('Say which tool to open.');
      }
    }
  }
}

/**
 * The assistant's `open_kube`: a cluster's pages, only ever opened. Opening may start the connection the user then sees; no
 * command is typed or run and no object is changed from here.
 */
export async function runOpenKube(action: OpenKubeAction): Promise<ExtensionAiOutcome> {
  const tabId = await openPage(action);
  return { tabId, clusterId: action.clusterId, page: action.page };
}
