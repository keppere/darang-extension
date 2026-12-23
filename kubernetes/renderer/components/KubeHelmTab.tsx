import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Button, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { formatKubeTime, kubeTimeTitle, useKubeZone } from '../kubeTime';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { rollbackRelease } from '../changeObject';
import { useKubeNamespaces } from '../useKubeNamespaces';
import type { KubeHelmRelease, KubeHelmReleaseDetail } from '@ext/kubernetes/shared/types';
import { YamlBox } from './YamlBox';
import { errorMessage } from '@shared/utils/errors';

type View = 'overview' | 'values' | 'manifest' | 'history';
type Values = 'user' | 'all';
const ALL = '__all__';

const TONE: Record<string, string> = {
  deployed: 'text-success border-success',
  failed: 'text-error border-error',
  'pending-install': 'text-warning border-warning',
  'pending-upgrade': 'text-warning border-warning',
  'pending-rollback': 'text-warning border-warning'
};

function Status({ value }: { value: string }) {
  return (
    <span
      className={`rounded border px-1.5 text-[10px] leading-4 ${TONE[value] ?? 'text-text-muted border-border'}`}
    >
      {value}
    </span>
  );
}

/**
 * Helm releases, read from the Secrets Helm keeps in the cluster (no helm needed): what is installed, its values,
 * its manifest and its history. A release can be rolled back; that is the one change here, and it is guarded like any
 * other change to the cluster.
 */
export function KubeHelmTab({ tab }: { tab: KubeTab }) {
  const zone = useKubeZone();
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const namespaces = useKubeNamespaces(clusterId);
  const [namespace, setNamespace] = useState(ALL);
  const [filter, setFilter] = useState('');
  const [releases, setReleases] = useState<KubeHelmRelease[]>([]);
  const [chosen, setChosen] = useState(tab.kubeToolArgs?.release);
  const [detail, setDetail] = useState<KubeHelmReleaseDetail | null>(null);
  const [revision, setRevision] = useState<number | undefined>(undefined);
  const [view, setView] = useState<View>('overview');
  const [values, setValues] = useState<Values>('user');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Opened again for another release (the tab is one per release, so this is for the generic one).
  // A different release is what restarts the selection, not a new object with the same names.
  const askedRelease = tab.kubeToolArgs?.release;
  const askedKey = askedRelease ? `${askedRelease.namespace}/${askedRelease.name}` : '';
  const [followedKey, setFollowedKey] = useState(askedKey);
  if (followedKey !== askedKey) {
    setFollowedKey(askedKey);
    if (askedRelease) {
      setChosen(askedRelease);
      setRevision(undefined);
    }
  }

  const latestList = useRef(0);
  const fetchList = useCallback(async () => {
    if (!clusterId) return;
    const mine = ++latestList.current;
    try {
      const list = await kubeApi.helmReleases({
        id: clusterId,
        ...(namespace === ALL ? {} : { namespace })
      });
      if (mine === latestList.current) setReleases(list);
    } catch (err) {
      if (mine === latestList.current) setError(errorMessage(err));
    } finally {
      if (mine === latestList.current) setLoading(false);
    }
  }, [clusterId, namespace]);
  // A different cluster or namespace starts a read, in the same render.
  const listKey = `${clusterId}/${namespace}`;
  const [readKey, setReadKey] = useState('');
  if (readKey !== listKey) {
    setReadKey(listKey);
    if (clusterId) {
      setLoading(true);
      setError('');
    }
  }
  useEffect(() => {
    // Run inside an async closure: what it sets lands after the read, not during the effect.
    void (async () => fetchList())();
  }, [fetchList]);
  const loadList = () => {
    setLoading(true);
    setError('');
    return fetchList();
  };

  const latestDetail = useRef(0);
  const loadDetail = useCallback(async () => {
    if (!clusterId || !chosen) return;
    const mine = ++latestDetail.current;
    try {
      const result = await kubeApi.helmRelease({
        id: clusterId,
        namespace: chosen.namespace,
        name: chosen.name,
        revision
      });
      if (mine === latestDetail.current) {
        setDetail(result);
        setError('');
      }
    } catch (err) {
      if (mine === latestDetail.current) {
        setDetail(null);
        setError(errorMessage(err));
      }
    }
  }, [clusterId, chosen, revision]);
  useEffect(() => {
    void (async () => loadDetail())();
  }, [loadDetail]);
  if ((!clusterId || !chosen) && detail) setDetail(null);

  const shown = useMemo(() => {
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return releases.filter(r => {
      const text = `${r.name} ${r.namespace} ${r.chart} ${r.status}`.toLowerCase();
      return terms.every(t => text.includes(t));
    });
  }, [releases, filter]);

  const rollBack = async (target: number) => {
    if (!detail) return;
    setBusy(true);
    try {
      if (await rollbackRelease(clusterId, detail.namespace, detail.name, target)) {
        setRevision(undefined);
        await Promise.all([loadList(), loadDetail()]);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0">
      <div className="border-border flex w-[44%] min-w-[320px] flex-col border-r">
        <div className="border-border flex min-h-(--header-height) shrink-0 items-center gap-2 border-b px-2 py-1">
          <div className="w-40 shrink-0">
            <Select
              size="sm"
              aria-label="Namespace"
              value={namespace}
              onChange={e => {
                setNamespace(e.target.value);
                setChosen(undefined);
                setDetail(null);
              }}
              options={[
                { value: ALL, label: 'All namespaces' },
                ...namespaces.map(n => ({ value: n, label: n }))
              ]}
            />
          </div>
          <div className="min-w-0 flex-1">
            <Input
              size="sm"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder="Filter releases…"
              aria-label="Filter releases"
              leftIcon={<Search size={12} />}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <Button size="sm" loading={loading} onClick={() => void loadList()}>
            Refresh
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-text-muted border-border sticky top-0 border-b text-left">
                <th className="bg-bg-base px-2 py-1 font-medium">Release</th>
                <th className="bg-bg-base px-2 py-1 font-medium">Chart</th>
                <th className="bg-bg-base px-2 py-1 font-medium">Rev</th>
                <th className="bg-bg-base px-2 py-1 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(r => {
                const active = chosen?.name === r.name && chosen.namespace === r.namespace;
                return (
                  <tr
                    key={`${r.namespace}/${r.name}`}
                    className={`border-border-subtle cursor-pointer border-b ${active ? 'bg-bg-active' : 'hover:bg-bg-hover'}`}
                    onClick={() => {
                      setChosen({ namespace: r.namespace, name: r.name });
                      setRevision(undefined);
                    }}
                  >
                    <td className="text-text-primary px-2 py-1">
                      {r.name}
                      <div className="text-text-muted text-[10px]">{r.namespace}</div>
                    </td>
                    <td className="text-text-secondary px-2 py-1">
                      {r.chart}
                      <div className="text-text-muted text-[10px]">
                        {r.chartVersion}
                        {r.appVersion ? ` · app ${r.appVersion}` : ''}
                      </div>
                    </td>
                    <td className="text-text-secondary px-2 py-1">{r.revision}</td>
                    <td className="px-2 py-1">
                      <Status value={r.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!loading && shown.length === 0 && (
            <div className="text-text-muted p-3 text-xs">
              {releases.length === 0 ? 'No Helm releases here.' : 'No release matches.'}
            </div>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {error && (
          <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
            {error}
          </div>
        )}
        {!detail ? (
          <div className="text-text-muted p-4 text-xs">Choose a release to see it.</div>
        ) : (
          <>
            <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1">
              <span className="text-text-primary text-xs font-medium">
                {detail.name} <span className="text-text-muted">· revision {detail.revision}</span>
              </span>
              <Status value={detail.status} />
              <div className="ml-auto">
                <SegmentedControl<View>
                  size="sm"
                  ariaLabel="Part of the release"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: 'overview', label: 'Overview' },
                    { value: 'values', label: 'Values' },
                    { value: 'manifest', label: 'Manifest' },
                    { value: 'history', label: 'History' }
                  ]}
                />
              </div>
            </div>
            {view === 'overview' && (
              <div className="min-h-0 flex-1 overflow-auto p-3 text-xs">
                <dl className="grid grid-cols-[8rem_1fr] gap-y-1">
                  <dt className="text-text-muted">Chart</dt>
                  <dd>
                    {detail.chart} {detail.chartVersion}
                  </dd>
                  <dt className="text-text-muted">App version</dt>
                  <dd>{detail.appVersion || '–'}</dd>
                  <dt className="text-text-muted">Namespace</dt>
                  <dd>{detail.namespace}</dd>
                  <dt className="text-text-muted">Updated</dt>
                  <dd title={kubeTimeTitle(detail.updated, zone)}>
                    {formatKubeTime(detail.updated, zone)}
                  </dd>
                  <dt className="text-text-muted">Description</dt>
                  <dd>{detail.description || '–'}</dd>
                  <dt className="text-text-muted">Hooks</dt>
                  <dd>
                    {detail.hooks.length === 0
                      ? 'none'
                      : detail.hooks
                          .map(h => `${h.kind} ${h.name} (${h.events.join(', ')})`)
                          .join('; ')}
                  </dd>
                </dl>
                {detail.notes && (
                  <pre className="selectable bg-bg-surface border-border mt-3 overflow-auto rounded border p-2 font-mono whitespace-pre-wrap">
                    {detail.notes}
                  </pre>
                )}
              </div>
            )}
            {view === 'values' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="border-border-subtle flex shrink-0 items-center gap-2 border-b px-3 py-1">
                  <SegmentedControl<Values>
                    size="sm"
                    ariaLabel="Which values"
                    value={values}
                    onChange={setValues}
                    options={[
                      { value: 'user', label: 'Yours' },
                      { value: 'all', label: 'With the chart’s defaults' }
                    ]}
                  />
                  <span className="text-text-muted text-[11px]">
                    As Helm stores them; values are not masked.
                  </span>
                </div>
                <div className="relative min-h-0 flex-1">
                  <YamlBox
                    label="Values"
                    value={values === 'user' ? detail.userValues : detail.allValues}
                    readOnly
                  />
                </div>
              </div>
            )}
            {view === 'manifest' && (
              <div className="relative min-h-0 flex-1">
                <YamlBox label="Manifest" value={detail.manifest} readOnly />
              </div>
            )}
            {view === 'history' && (
              <div className="min-h-0 flex-1 overflow-auto p-3">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="text-text-muted border-border border-b text-left">
                      <th className="py-1 pr-2 font-medium">Rev</th>
                      <th className="py-1 pr-2 font-medium">Status</th>
                      <th className="py-1 pr-2 font-medium">Chart</th>
                      <th className="py-1 pr-2 font-medium">Updated</th>
                      <th className="py-1 pr-2 font-medium">Description</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.history.map(h => (
                      <tr key={h.revision} className="border-border-subtle border-b">
                        <td className="py-1 pr-2">{h.revision}</td>
                        <td className="py-1 pr-2">
                          <Status value={h.status} />
                        </td>
                        <td className="py-1 pr-2">
                          {h.chart} {h.chartVersion}
                        </td>
                        <td className="py-1 pr-2" title={kubeTimeTitle(h.updated, zone)}>
                          {formatKubeTime(h.updated, zone)}
                        </td>
                        <td className="py-1 pr-2">{h.description}</td>
                        <td className="py-1 text-right whitespace-nowrap">
                          <Button size="sm" onClick={() => setRevision(h.revision)}>
                            Show
                          </Button>{' '}
                          {/* The history is newest first: the first is the revision in use, which cannot be rolled back to. */}
                          {h.revision !== detail.history[0].revision && (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={busy || cluster?.readOnly}
                              title={cluster?.readOnly ? 'This cluster is read-only' : undefined}
                              onClick={() => void rollBack(h.revision)}
                            >
                              Roll back…
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
