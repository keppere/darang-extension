import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Button, Combobox, Input, Select, SegmentedControl } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { useKubeNamespaces } from '../useKubeNamespaces';
import type { KubeAccessAnswer, KubeRbacRules, KubeRbacWhoCan } from '@ext/kubernetes/shared/types';
import { kubeResourceLabel } from '@ext/kubernetes/shared/kubeResources';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-rbac');

type Mode = 'mine' | 'who';
const VERBS = ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete', 'deletecollection'];
const ALL = '__all__';

const join = (list: string[]) => (list.length === 0 ? '–' : list.join(', '));

/**
 * What this account may do in a namespace, and who else can do something: the cluster's roles and bindings, read
 * and evaluated here. Nothing on this tab changes the cluster.
 */
export function KubeRbacTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const resources = useKubeStore(s => s.resources[clusterId]);
  const namespaces = useKubeNamespaces(clusterId);
  const [mode, setMode] = useState<Mode>('mine');
  const [namespace, setNamespace] = useState(tab.kubeToolArgs?.namespace ?? ALL);

  const [rules, setRules] = useState<KubeRbacRules | null>(null);
  const [filter, setFilter] = useState('');
  const [verb, setVerb] = useState('get');
  const [resource, setResource] = useState('');
  const [name, setName] = useState('');
  const [who, setWho] = useState<KubeRbacWhoCan | null>(null);
  const [can, setCan] = useState<KubeAccessAnswer | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const scope = namespace === ALL ? '' : namespace;
  // An answer is for the question that was asked: changing the question empties it.
  const question = [verb, resource, name, namespace].join('\u0000');
  const [answeredQuestion, setAnsweredQuestion] = useState(question);
  if (answeredQuestion !== question) {
    setAnsweredQuestion(question);
    setCan(null);
    setWho(null);
  }
  // Opened again for another namespace (the tab is one per cluster).
  const askedNamespace = tab.kubeToolArgs?.namespace;
  const [followedNamespace, setFollowedNamespace] = useState(askedNamespace);
  if (followedNamespace !== askedNamespace) {
    setFollowedNamespace(askedNamespace);
    if (askedNamespace) setNamespace(askedNamespace);
  }
  const latest = useRef(0);

  useEffect(() => {
    if (!clusterId) return;
    void bestEffort(
      useKubeStore.getState().loadResources(clusterId),
      'load cluster resources',
      log
    );
  }, [clusterId]);

  const options = useMemo(
    () =>
      (resources ?? [])
        .filter(r => r.verbs.length > 0)
        .map(r => ({ value: `${r.group}|${r.resource}`, label: kubeResourceLabel(r) })),
    [resources]
  );
  const picked = useMemo(() => {
    const [group, plural] = resource.split('|');
    return resources?.find(r => r.group === group && r.resource === plural);
  }, [resource, resources]);

  const readMine = useCallback(async () => {
    if (!clusterId) return;
    const mine = ++latest.current;
    try {
      const result = await kubeApi.rbacRules({ id: clusterId, namespace: scope });
      if (mine === latest.current) setRules(result);
    } catch (err) {
      if (mine === latest.current) setError(errorMessage(err));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [clusterId, scope]);

  // Reading the rules (for this cluster and namespace) starts from here, in the same render.
  const mineKey = mode === 'mine' && clusterId ? `${clusterId}\u0000${scope}` : '';
  const [startedMine, setStartedMine] = useState('');
  if (startedMine !== mineKey) {
    setStartedMine(mineKey);
    if (mineKey) {
      setLoading(true);
      setError('');
    }
  }
  useEffect(() => {
    // Run inside an async closure: what it sets lands after the read, not during the effect.
    if (mode === 'mine') void (async () => readMine())();
  }, [mode, readMine]);
  const loadMine = () => {
    setLoading(true);
    setError('');
    return readMine();
  };

  const check = picked && {
    verb,
    group: picked.group,
    resource: picked.resource,
    ...(picked.namespaced && scope ? { namespace: scope } : {}),
    ...(name.trim() ? { name: name.trim() } : {})
  };

  const askWho = async () => {
    if (!check) return;
    const mine = ++latest.current;
    setLoading(true);
    setError('');
    setCan(null);
    try {
      const result = await kubeApi.rbacWhoCan({ id: clusterId, check });
      if (mine === latest.current) setWho(result);
    } catch (err) {
      if (mine === latest.current) setError(errorMessage(err));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  };

  const askCan = async () => {
    if (!check) return;
    setError('');
    try {
      setCan(await kubeApi.rbacCan({ id: clusterId, check }));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const shownRules = useMemo(() => {
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return (rules?.rules ?? []).filter(rule => {
      const text = [...rule.resources, ...rule.apiGroups, ...rule.verbs, ...rule.resourceNames]
        .join(' ')
        .toLowerCase();
      return terms.every(t => text.includes(t));
    });
  }, [rules, filter]);

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <SegmentedControl<Mode>
          size="sm"
          ariaLabel="What to look at"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'mine', label: 'What I can do' },
            { value: 'who', label: 'Who can' }
          ]}
        />
        <div className="w-52 shrink-0">
          <Select
            size="sm"
            aria-label="Namespace"
            value={namespace}
            onChange={e => setNamespace(e.target.value)}
            options={[
              { value: ALL, label: 'Cluster-wide' },
              ...namespaces.map(n => ({ value: n, label: n }))
            ]}
          />
        </div>
        {mode === 'mine' && (
          <>
            <div className="w-56 min-w-0">
              <Input
                size="sm"
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder="Filter rules…"
                aria-label="Filter rules"
                leftIcon={<Search size={12} />}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button size="sm" loading={loading} onClick={() => void loadMine()}>
              Refresh
            </Button>
          </>
        )}
      </div>

      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {error}
        </div>
      )}

      {mode === 'mine' ? (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {rules?.incomplete && (
            <div className="text-warning mb-2 text-xs">
              The cluster could not list everything this account may do.
              {rules.evaluationError ? ` ${rules.evaluationError}` : ''}
            </div>
          )}
          <table className="w-full table-fixed border-collapse text-xs">
            <thead>
              <tr className="text-text-muted border-border border-b text-left">
                <th className="w-1/3 py-1 pr-3 font-medium">Resources</th>
                <th className="w-1/5 py-1 pr-3 font-medium">API groups</th>
                <th className="w-1/4 py-1 pr-3 font-medium">Verbs</th>
                <th className="py-1 font-medium">Only named</th>
              </tr>
            </thead>
            <tbody>
              {shownRules.map((rule, i) => (
                <tr key={i} className="border-border-subtle text-text-primary border-b align-top">
                  <td className="py-1 pr-3 font-mono break-words">{join(rule.resources)}</td>
                  <td className="py-1 pr-3 font-mono break-words">
                    {rule.apiGroups.map(g => g || 'core').join(', ') || '–'}
                  </td>
                  <td className="py-1 pr-3 font-mono break-words">{join(rule.verbs)}</td>
                  <td className="py-1 font-mono break-words">{join(rule.resourceNames)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rules && shownRules.length === 0 && (
            <div className="text-text-muted py-3 text-xs">No rule matches.</div>
          )}
          {rules && rules.nonResourceRules.length > 0 && !filter.trim() && (
            <div className="text-text-muted mt-4 text-xs">
              Also allowed:{' '}
              {rules.nonResourceRules
                .map(r => `${r.verbs.join('/')} ${r.urls.join(', ')}`)
                .join('; ')}
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <div className="w-36">
              <Select
                size="sm"
                label="Verb"
                value={verb}
                onChange={e => setVerb(e.target.value)}
                options={VERBS.map(v => ({ value: v, label: v }))}
              />
            </div>
            <div className="w-64">
              <Combobox
                size="sm"
                label="Resource"
                value={resource}
                onChange={setResource}
                options={options}
                placeholder="Choose a resource…"
              />
            </div>
            <div className="w-48">
              <Input
                size="sm"
                label="Name (optional)"
                value={name}
                onChange={e => setName(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={!check}
              loading={loading}
              onClick={() => void askWho()}
            >
              Who can
            </Button>
            <Button size="sm" disabled={!check} onClick={() => void askCan()}>
              Can I?
            </Button>
            {can && (
              <span className={`text-xs ${can.allowed ? 'text-success' : 'text-error'}`}>
                {can.allowed
                  ? 'Yes, this account can.'
                  : `No.${can.reason ? ` ${can.reason}` : ''}`}
              </span>
            )}
          </div>
          {picked && !picked.namespaced && scope && (
            <div className="text-text-muted mb-2 text-xs">
              {kubeResourceLabel(picked)} is not in a namespace, so the namespace is left out.
            </div>
          )}
          {who?.warnings.map(w => (
            <div key={w} className="text-warning mb-1 text-xs">
              {w}
            </div>
          ))}
          {who && (
            <table className="w-full table-fixed border-collapse text-xs">
              <thead>
                <tr className="text-text-muted border-border border-b text-left">
                  <th className="w-24 py-1 pr-3 font-medium">Kind</th>
                  <th className="w-1/3 py-1 pr-3 font-medium">Name</th>
                  <th className="py-1 font-medium">Through</th>
                </tr>
              </thead>
              <tbody>
                {who.subjects.map(s => (
                  <tr
                    key={`${s.kind}/${s.namespace ?? ''}/${s.name}`}
                    className="border-border-subtle text-text-primary border-b align-top"
                  >
                    <td className="py-1 pr-3">{s.kind}</td>
                    <td className="py-1 pr-3 font-mono break-words">
                      {s.namespace ? `${s.namespace}/` : ''}
                      {s.name}
                      {s.onlyNamed && (
                        <div className="text-text-muted">only {s.onlyNamed.join(', ')}</div>
                      )}
                    </td>
                    <td className="text-text-secondary py-1 break-words">{s.via.join('; ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!who && (
            <div className="text-text-muted text-xs">
              Choose a verb and a resource to see who the cluster’s roles let do it.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
