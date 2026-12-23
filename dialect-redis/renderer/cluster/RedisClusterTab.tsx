// ──────────────────────────────────────────────
// The Cluster tab: the cluster's state and slot coverage, and each node
// with its role, slots and health; masters also show memory, clients, ops/sec and keys from their own INFO.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { extensionInvoke } from '@host/renderer/ipc';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, LogoLoader } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import type {
  RedisClusterNodeRow,
  RedisClusterOverview
} from '@ext/dialect-redis/shared/redisCluster';

type Load =
  | { status: 'loading'; data: RedisClusterOverview | null; error: null }
  | { status: 'ready'; data: RedisClusterOverview; error: null }
  | { status: 'error'; data: RedisClusterOverview | null; error: string };

function NodeRow({ node }: { node: RedisClusterNodeRow }) {
  const replica = node.role === 'replica';
  return (
    <tr data-testid="redis-cluster-node" className="border-border-subtle border-b">
      <td className={`px-3 py-1.5 font-mono ${replica ? 'pl-8' : ''}`}>{node.address}</td>
      <td className="px-3 py-1.5">
        {replica ? (
          <span className="text-text-secondary">replica</span>
        ) : (
          <Badge variant="info">master</Badge>
        )}
        {node.flags.includes('myself') && <span className="text-text-muted ml-1">(asked)</span>}
      </td>
      <td className="px-3 py-1.5 font-mono" data-testid="redis-cluster-node-slots">
        {node.slots || '—'}
        {node.slotCount > 0 && <span className="text-text-muted"> ({node.slotCount})</span>}
      </td>
      <td className="px-3 py-1.5" data-testid="redis-cluster-node-health">
        {node.failing ? (
          <span className="text-status-error">
            {node.flags.includes('fail') ? 'failed' : 'not answering'}
          </span>
        ) : node.connected ? (
          <span className="text-status-success">ok</span>
        ) : (
          <span className="text-status-warning">disconnected</span>
        )}
      </td>
      <td className="px-3 py-1.5 text-right font-mono">{node.keys ?? ''}</td>
      <td className="px-3 py-1.5 text-right font-mono">{node.usedMemory ?? ''}</td>
      <td className="px-3 py-1.5 text-right font-mono">{node.clients ?? ''}</td>
      <td className="px-3 py-1.5 text-right font-mono">{node.opsPerSec ?? ''}</td>
    </tr>
  );
}

export function RedisClusterTab({ payload }: TabViewProps<'redis-cluster'>) {
  const { connectionId } = payload;
  const [load, setLoad] = useState<Load>({ status: 'loading', data: null, error: null });
  const seq = useRef(0);

  const fetchOverview = useCallback(() => {
    const mine = ++seq.current;
    extensionInvoke('redis:cluster-overview', { connectionId }).then(
      data => {
        if (mine === seq.current) setLoad({ status: 'ready', data, error: null });
      },
      (err: unknown) => {
        if (mine === seq.current) {
          setLoad(prev => ({ status: 'error', data: prev.data, error: errorMessage(err) }));
        }
      }
    );
  }, [connectionId]);

  const reload = useCallback(() => {
    setLoad(prev => ({ status: 'loading', data: prev.data, error: null }));
    fetchOverview();
  }, [fetchOverview]);

  useEffect(fetchOverview, [fetchOverview]);

  const data = load.data;
  return (
    <div
      data-testid="redis-cluster-tab"
      className="bg-bg-app flex h-full min-h-0 w-full flex-col text-xs"
    >
      <div className="border-border-subtle flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2">
        {data && (
          <>
            <span data-testid="redis-cluster-state">
              State{' '}
              <strong className={data.state === 'ok' ? 'text-status-success' : 'text-status-error'}>
                {data.state}
              </strong>
            </span>
            <span>
              Slots served <strong className="font-mono">{data.slotsOk}</strong> of 16384
            </span>
            <span data-testid="redis-cluster-size">
              {data.size} masters · {data.knownNodes} nodes
            </span>
          </>
        )}
        <Button
          type="button"
          variant="icon"
          size="sm"
          className="ml-auto"
          title="Reload"
          aria-label="Reload cluster nodes"
          onClick={reload}
        >
          <RefreshCw size={13} className={load.status === 'loading' ? 'animate-spin' : undefined} />
        </Button>
      </div>
      {load.error && (
        <div
          data-testid="redis-cluster-error"
          className="text-status-error border-border-subtle border-b px-3 py-1.5"
        >
          {load.error}
        </div>
      )}
      {!data && load.status === 'loading' && (
        <div className="flex flex-1 items-center justify-center p-6">
          <LogoLoader size="sm" />
        </div>
      )}
      {data && (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse">
            <thead className="text-text-secondary text-left">
              <tr className="border-border-subtle border-b">
                <th className="px-3 py-1.5 font-medium">Node</th>
                <th className="px-3 py-1.5 font-medium">Role</th>
                <th className="px-3 py-1.5 font-medium">Slots</th>
                <th className="px-3 py-1.5 font-medium">Health</th>
                <th className="px-3 py-1.5 text-right font-medium">Keys</th>
                <th className="px-3 py-1.5 text-right font-medium">Memory</th>
                <th className="px-3 py-1.5 text-right font-medium">Clients</th>
                <th className="px-3 py-1.5 text-right font-medium">Ops/s</th>
              </tr>
            </thead>
            <tbody>
              {data.nodes.map(node => (
                <NodeRow key={node.id} node={node} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
