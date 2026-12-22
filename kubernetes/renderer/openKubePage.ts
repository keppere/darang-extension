import type { KubePageId } from './kubeTree';
import { openKubeOverviewTab } from './openKubeCluster';
import { openKubeApplications, openKubeForwards, openKubeHelm } from './openKubeTool';

/** Open the tab a page row of the tree stands for. */
export function openKubePage(clusterId: string, page: KubePageId): void {
  if (page === 'overview') openKubeOverviewTab(clusterId);
  else if (page === 'applications') openKubeApplications(clusterId);
  else if (page === 'helm') openKubeHelm(clusterId);
  else openKubeForwards(clusterId);
}
