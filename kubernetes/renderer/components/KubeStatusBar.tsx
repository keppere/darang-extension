import type { ReactNode } from 'react';
import { KubeClusterIcon } from '../kubeIcons';
import { scopeOf, useKubeStore } from '../kube.store';
import { useKubeTabStatusStore, type KubeListStatus } from '../kubeTabStatus.store';
import { kubeGroupOf } from '@ext/kubernetes/shared/kubeResources';
import { StatusFacts, StatusVersionBadge, type StatusTone } from '@host/renderer/ui';

/** The rows of a list, the way the grid footer says them: `24 items`, `3 of 24 items`, `500+ items`. */
export function listCountText(s: Pick<KubeListStatus, 'shown' | 'loaded' | 'more' | 'filtered'>) {
  const unit = (n: number) => `${n.toLocaleString()} item${n === 1 ? '' : 's'}`;
  const total = `${s.loaded.toLocaleString()}${s.more ? '+' : ''}`;
  if (s.filtered) return `${s.shown.toLocaleString()} of ${total} items`;
  return s.more ? `${total} items` : unit(s.loaded);
}

/** The follow / watch state of a list or single object tab: what it says and why. */
function followOf({
  live,
  retrying,
  deleted
}: {
  live: boolean;
  retrying?: boolean;
  deleted?: boolean;
}): { text: string; hint: string } {
  if (deleted) return { text: 'Deleted', hint: 'Object was deleted from the cluster' };
  if (live) return { text: 'Live', hint: 'Changes arrive as they happen' };
  if (retrying)
    return { text: 'Reconnecting…', hint: 'Not following changes; trying to reconnect' };
  return { text: 'Paused', hint: 'Not following changes' };
}

/**
 * The status bar's left side on a cluster's tab: the version the cluster runs, and nothing else. What it
 * connects to, which namespace it reads, how careful to be and — on a list — how many rows it holds and
 * whether they follow the cluster are in the popup over the badge.
 */
export function KubeStatusBar({
  tabId,
  payload
}: {
  tabId: string;
  payload: { clusterId: string };
}) {
  const clusterId = payload.clusterId;
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const connection = useKubeStore(s => s.connections[clusterId]);
  const resources = useKubeStore(s => s.resources[clusterId]);
  const scopes = useKubeStore(s => s.scope);
  const status = useKubeTabStatusStore(s => s.byTab[tabId]);

  const scope = scopeOf(cluster, scopes);
  const state = connection?.state ?? 'disconnected';
  const waiting = state === 'connecting' && !!connection?.pendingExec;

  // Precedence: state first (disconnected, connecting, error).
  // Only when state === 'connected' does reachable.ok === false take effect.
  const isUnreachable = state === 'connected' && connection?.reachable?.ok === false;
  const isReachable = !isUnreachable;

  const tone: StatusTone =
    state === 'error' || isUnreachable
      ? 'error'
      : state === 'connecting'
        ? 'busy'
        : state === 'disconnected'
          ? 'idle'
          : 'ok';

  const label = waiting
    ? 'Waiting for credential approval'
    : state === 'connecting'
      ? 'Connecting…'
      : state === 'error'
        ? 'Connection lost'
        : state === 'disconnected'
          ? 'Not connected'
          : isUnreachable
            ? 'Not reachable'
            : 'Connected';

  const reachTime = connection?.reachable?.since
    ? new Date(connection.reachable.since).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : '';

  const title = isUnreachable
    ? `${connection?.reachable?.error ?? 'The cluster is not answering.'}${reachTime ? ` Not reachable since ${reachTime}.` : ''}`
    : (connection?.message ?? (tone === 'ok' ? undefined : label));

  // What this tab follows, when it follows anything.
  const follow =
    status?.type === 'list'
      ? followOf({
          live: isReachable ? status.live : false,
          retrying: isReachable ? status.retrying : false
        })
      : status?.type === 'object'
        ? followOf({
            live: isReachable ? status.live : false,
            retrying: isReachable ? status.reconnecting : false,
            deleted: status.deleted
          })
        : undefined;
  const items =
    status?.type === 'list'
      ? status.loading && status.loaded === 0
        ? 'Loading…'
        : listCountText(status)
      : undefined;

  const facts: Array<[string, ReactNode]> = [
    ['State:', label],
    ['Cluster:', cluster?.name],
    ['API server:', cluster?.serverUrl],
    ['Context:', cluster?.contextName],
    ['Namespace:', scope ?? 'All namespaces'],
    ['Mode:', cluster?.readOnly ? 'Read-only' : 'Read and write'],
    ['Environment:', cluster?.environment],
    ['Server version:', connection?.serverVersion],
    ['Kinds served:', resources ? resources.length : undefined],
    [
      'Custom kinds:',
      resources ? resources.filter(r => kubeGroupOf(r) === 'custom').length : undefined
    ],
    ['Items:', items],
    ['Following:', follow && <span title={follow.hint}>{follow.text}</span>]
  ];

  return (
    <StatusVersionBadge
      icon={<KubeClusterIcon size={11} />}
      label={connection?.serverVersion ?? label}
      tone={tone}
      title={title}
      popupWidth={420}
    >
      <StatusFacts rows={facts} labelWidth={130} />
    </StatusVersionBadge>
  );
}
