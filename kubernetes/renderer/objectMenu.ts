import { createElement } from 'react';
import { ListTree } from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import type { KubeObjectRef, KubeResourceInfo } from '@ext/kubernetes/shared/types';
import {
  canRestart,
  canScale,
  cordonNode,
  deleteObject,
  drainNode,
  isNodeRef,
  isReadOnlyCluster,
  restartObject,
  scaleObject
} from './changeObject';
import { canOpenAsDatabase, openAsDatabase } from './openAsDatabase';
import { isPodRef, openKubeLogs, openKubeObject, openKubeShell } from './openKubeObject';
import {
  openKubeCompare,
  openKubeForwards,
  openKubeMultiList,
  openMergedLogsFor
} from './openKubeTool';
import { kubeKindTitle } from './kubeTree';
import { openKubeKind } from './openKubeObject';

/** Kinds that select pods: their logs can be read together. */
const SELECTS_PODS = new Set([
  'apps/deployments',
  'apps/statefulsets',
  'apps/daemonsets',
  'apps/replicasets',
  'batch/jobs',
  '/services'
]);
const selectsPods = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  SELECTS_PODS.has(`${ref.group}/${ref.resource}`);
/** A Service or a pod: something a port can be forwarded to. */
const hasPorts = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  ref.group === '' && (ref.resource === 'services' || ref.resource === 'pods');

/**
 * What can be done with one object, wherever it is listed: the tree, a list tab, the launcher's search. One
 * definition, so every surface offers the same actions in the same order. On a read-only cluster the changes
 * stay in the menu but cannot be chosen, and say why.
 */
export function kubeObjectMenu(clusterId: string, ref: KubeObjectRef): MenuItem[] {
  const locked = isReadOnlyCluster(clusterId);
  const note = locked ? ' (cluster is read-only)' : '';
  const change = (label: string, run: () => void, danger = false): MenuItem => ({
    label: `${label}${note}`,
    disabled: locked,
    danger,
    onClick: run
  });

  return [
    { label: 'Open', onClick: () => openKubeObject(clusterId, ref) },
    { label: 'View YAML', onClick: () => openKubeObject(clusterId, ref, 'yaml') },
    { label: 'Events', onClick: () => openKubeObject(clusterId, ref, 'events') },
    ...(isPodRef(ref)
      ? [
          { divider: true },
          { label: 'Logs', onClick: () => openKubeLogs(clusterId, ref) },
          change('Shell', () => openKubeShell(clusterId, ref))
        ]
      : []),
    ...(selectsPods(ref)
      ? [
          { divider: true },
          { label: 'Logs of all pods', onClick: () => void openMergedLogsFor(clusterId, ref) }
        ]
      : []),
    ...(hasPorts(ref)
      ? [
          {
            label: 'Forward ports…',
            // A forward changes nothing in the cluster, so no read-only gate (as for a database tunnel).
            onClick: () => openKubeForwards(clusterId, ref)
          }
        ]
      : []),
    ...(canOpenAsDatabase(ref)
      ? [
          { divider: true },
          // Reading a database through a tunnel changes nothing in the cluster: no read-only gate here.
          { label: 'Open as database…', onClick: () => void openAsDatabase(clusterId, ref) }
        ]
      : []),
    ...(canScale(ref) || canRestart(ref) || isNodeRef(ref)
      ? [
          { divider: true },
          ...(canScale(ref) ? [change('Scale…', () => void scaleObject(clusterId, ref))] : []),
          ...(canRestart(ref) ? [change('Restart', () => void restartObject(clusterId, ref))] : []),
          ...(isNodeRef(ref)
            ? [
                change('Cordon', () => void cordonNode(clusterId, ref, true)),
                change('Uncordon', () => void cordonNode(clusterId, ref, false)),
                change('Drain…', () => void drainNode(clusterId, ref), true)
              ]
            : [])
        ]
      : []),
    { divider: true },
    { label: 'Copy name', onClick: () => void navigator.clipboard.writeText(ref.name) },
    ...(ref.namespace
      ? [
          {
            label: 'Copy namespace/name',
            onClick: () => void navigator.clipboard.writeText(`${ref.namespace}/${ref.name}`)
          }
        ]
      : []),
    { divider: true },
    { label: 'Compare with another cluster…', onClick: () => openKubeCompare(clusterId, ref) },
    change('Delete…', () => void deleteObject(clusterId, ref), true)
  ];
}

/**
 * What can be done with a kind of resource wherever its row is shown: the Resources tab and the launcher's trees.
 * `refresh` reads its objects again.
 */
export function kubeKindMenu(
  clusterId: string,
  info: KubeResourceInfo,
  refresh: () => void
): MenuItem[] {
  return [
    {
      label: 'Open list',
      icon: createElement(ListTree, { size: 14 }),
      onClick: () => openKubeKind(clusterId, info)
    },
    {
      label: 'List in all clusters',
      icon: createElement(ListTree, { size: 14 }),
      onClick: () =>
        openKubeMultiList(
          clusterId,
          { group: info.group, version: info.version, resource: info.resource },
          kubeKindTitle(info)
        )
    },
    { label: 'Refresh', onClick: refresh }
  ];
}
