import { NETWORK_CONFIG_OVERVIEWS } from './networkConfig';
import { STORAGE_ACCESS_CLUSTER_OVERVIEWS } from './storageAccessCluster';
import type { KindOverview } from './types';
import { WORKLOAD_OVERVIEWS } from './workloads';

export type { KindOverview, OverviewContext, OverviewRow, OverviewSection } from './types';
export { genericOverview } from './generic';

const ALL: KindOverview[] = [
  ...WORKLOAD_OVERVIEWS,
  ...NETWORK_CONFIG_OVERVIEWS,
  ...STORAGE_ACCESS_CLUSTER_OVERVIEWS
];

const BY_KIND = new Map(ALL.map(entry => [`${entry.group}/${entry.kind}`, entry]));

/** benPocket's overview for a kind, or undefined: the generic summary stays for kinds benPocket has no page for. */
export function overviewFor(group: string, kind: string): KindOverview | undefined {
  return BY_KIND.get(`${group}/${kind}`);
}
