import { NETWORK_CONFIG_COLUMNS } from './networkConfig';
import { STORAGE_ACCESS_CLUSTER_COLUMNS } from './storageAccessCluster';
import type { KubeColumnSpec, KubeKindColumns } from './types';
import { WORKLOAD_COLUMNS } from './workloads';

export type {
  ColumnContext,
  KubeColumnSpec,
  KubeKindColumns,
  KubeLinkTarget,
  KubeObject
} from './types';

const ALL: KubeKindColumns[] = [
  ...WORKLOAD_COLUMNS,
  ...NETWORK_CONFIG_COLUMNS,
  ...STORAGE_ACCESS_CLUSTER_COLUMNS
];

const key = (group: string, resource: string) => `${group}/${resource}`;
const BY_KIND = new Map(ALL.map(entry => [key(entry.group, entry.resource), entry.columns]));

/** benPocket's columns for a kind, or undefined: a custom resource or a kind benPocket has no table for keeps the server's own columns. */
export function columnsFor(group: string, resource: string): KubeColumnSpec[] | undefined {
  return BY_KIND.get(key(group, resource));
}
