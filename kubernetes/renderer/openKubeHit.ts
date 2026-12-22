import { pushRecentConnectionId } from '@host/renderer/recentConnections';
import type { KubeIndexHit, KubeObjectRef } from '@ext/kubernetes/shared/types';
import { connectKubeCluster } from './openKubeCluster';
import { openKubeObject } from './openKubeObject';
import { ensureKubeResourcesTab } from './kubeTabs';

/** What it takes to open an object found by search again. */
export const refOfHit = (hit: KubeIndexHit): KubeObjectRef => ({
  group: hit.group,
  version: hit.version,
  resource: hit.resource,
  kind: hit.kind,
  ...(hit.namespace ? { namespace: hit.namespace } : {}),
  name: hit.name
});

/**
 * Open an object found in the search index: connect to its cluster first (it may not be open, or even
 * reachable), give the cluster its section, then open the object under it. Returns whether it opened.
 */
export async function openKubeHit(hit: KubeIndexHit, view?: 'yaml' | 'events'): Promise<boolean> {
  if (!(await connectKubeCluster(hit.clusterId))) return false;
  ensureKubeResourcesTab(hit.clusterId);
  openKubeObject(hit.clusterId, refOfHit(hit), view);
  pushRecentConnectionId(hit.clusterId);
  return true;
}
