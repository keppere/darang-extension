import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, Input, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { normalizeForCompare } from '../compare';
import { YamlDiff } from './YamlBox';
import { useScopedKubeClustersKeeping } from '../scopedClusters';
import { errorMessage } from '@shared/utils/errors';

/**
 * One object here, and the one of the same name in another cluster, side by side with what differs in every cluster
 * (ids, times, status, counters) taken out. Secrets are compared as the masks they are shown as. Reading only.
 */
export function KubeCompareTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const ref = tab.kubeToolArgs?.ref;
  const clusters = useScopedKubeClustersKeeping(tab.kubeToolArgs?.other?.clusterId).filter(
    c => c.id !== clusterId && !c.decryptionRequired
  );
  const here = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const [otherId, setOtherId] = useState(tab.kubeToolArgs?.other?.clusterId ?? '');
  // Clusters may arrive after the tab does (it was restored): the first one is the default.
  if (!otherId && clusters[0]) setOtherId(clusters[0].id);
  const [namespace, setNamespace] = useState(ref?.namespace ?? '');
  const [name, setName] = useState(ref?.name ?? '');
  const [pair, setPair] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const latest = useRef(0);
  const compare = useCallback(async () => {
    if (!ref || !otherId) return;
    const mine = ++latest.current;
    setLoading(true);
    setError('');
    setPair(null);
    const there = {
      ...ref,
      namespace: ref.namespace === undefined ? undefined : namespace || undefined,
      name
    };
    try {
      const [before, after] = await Promise.all([
        kubeApi.object({ id: clusterId, ref, format: 'yaml' }),
        kubeApi.object({ id: otherId, ref: there, format: 'yaml' }).catch(err => {
          throw new Error(
            (err as { status?: number }).status === 404 || /not found/i.test(errorMessage(err))
              ? `${name} is not in the other cluster.`
              : errorMessage(err)
          );
        })
      ]);
      if (mine === latest.current) {
        setPair({ before: normalizeForCompare(before), after: normalizeForCompare(after) });
      }
    } catch (err) {
      if (mine === latest.current) setError(errorMessage(err));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [clusterId, otherId, ref, namespace, name]);

  // A read in flight when the other cluster changes or the tab closes lands nowhere.
  const cancelReads = useCallback(() => {
    latest.current++;
  }, []);

  // Compare as soon as there is something to compare with: once, when the other cluster is known.
  const compared = useRef(false);
  const compareOnce = useEffectEvent(() => {
    if (ref && otherId && !compared.current) {
      compared.current = true;
      void compare();
    }
  });
  // The button makes later comparisons.
  useEffect(() => {
    compareOnce();
    return cancelReads;
  }, [otherId, cancelReads]);

  if (!ref) return null;
  const same = pair && pair.before === pair.after;

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <span className="text-text-primary text-xs font-medium">
          {here?.name} · {ref.kind ?? ref.resource} {ref.name}
        </span>
        <span className="text-text-muted text-xs">with</span>
        <div className="w-48 shrink-0">
          <Select
            size="sm"
            aria-label="Other cluster"
            value={otherId}
            onChange={e => setOtherId(e.target.value)}
            options={clusters.map(c => ({ value: c.id, label: c.name }))}
            placeholder="Another cluster"
          />
        </div>
        {ref.namespace !== undefined && (
          <div className="w-36 shrink-0">
            <Input
              size="sm"
              aria-label="Namespace there"
              value={namespace}
              onChange={e => setNamespace(e.target.value)}
              placeholder="namespace"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        )}
        <div className="w-44 shrink-0">
          <Input
            size="sm"
            aria-label="Name there"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="name"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <Button
          size="sm"
          variant="primary"
          loading={loading}
          disabled={!otherId || !name}
          onClick={() => void compare()}
        >
          Compare
        </Button>
        {same && <span className="text-success text-xs">No difference.</span>}
      </div>
      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {error}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {pair ? (
          <YamlDiff before={pair.before} after={pair.after} />
        ) : (
          !error &&
          !loading && (
            <div className="text-text-muted p-4 text-xs">Choose a cluster to compare with.</div>
          )
        )}
      </div>
    </div>
  );
}
