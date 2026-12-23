import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { ExternalLink, Play, Square, Trash2 } from 'lucide-react';
import { Button, Combobox, Input, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { pickNamespace, useKubeNamespaces } from '../useKubeNamespaces';
import { formatForwardPairs, parseForwardPairs } from '../forwardPairs';
import type {
  KubeActiveForward,
  KubeForwardTarget,
  KubeSavedForward
} from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';

type Kind = KubeForwardTarget['kind'];

const PROBLEM_POLL_MS = 3000;

const targetText = (t: KubeForwardTarget) => `${t.kind}/${t.namespace}/${t.name}`;

/** The first port a Service or pod offers, as a starting point for the field. */
function firstPort(json: unknown, kind: Kind): string {
  const doc = json as {
    spec?: {
      ports?: Array<{ port?: number }>;
      containers?: Array<{ ports?: Array<{ containerPort?: number }> }>;
    };
  };
  const port =
    kind === 'service'
      ? doc.spec?.ports?.[0]?.port
      : doc.spec?.containers?.find(c => c.ports?.length)?.ports?.[0]?.containerPort;
  return port ? `:${port}` : '';
}

/**
 * Ports of a Service or pod, forwarded to this computer. They listen on 127.0.0.1 only, for as long as the cluster
 * stays connected or until stopped. Forwards can be kept (on this device) and started again.
 */
export function KubeForwardsTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const start = tab.kubeToolArgs?.ref;
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const namespaces = useKubeNamespaces(clusterId);

  const [kind, setKind] = useState<Kind>(start?.resource === 'pods' ? 'pod' : 'service');
  const [chosenNamespace, setNamespace] = useState(start?.namespace ?? '');
  const [name, setName] = useState(start?.name ?? '');
  const [ports, setPorts] = useState('');
  const [names, setNames] = useState<string[]>([]);
  const [active, setActive] = useState<KubeActiveForward[]>([]);
  const [saved, setSaved] = useState<KubeSavedForward[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // The namespace defaults to the first one there is, once they are known.
  const namespace = chosenNamespace || (pickNamespace(namespaces, cluster?.defaultNamespace) ?? '');

  // Choosing a target suggests its first port. Only the newest choice may fill the field.
  const chosen = useRef(0);
  const suggestPorts = async (value: string, forKind: Kind, inNamespace: string) => {
    const mine = ++chosen.current;
    if (!value || !inNamespace) return;
    try {
      const text = await kubeApi.object({
        id: clusterId,
        ref: {
          group: '',
          version: 'v1',
          resource: forKind === 'service' ? 'services' : 'pods',
          namespace: inNamespace,
          name: value
        },
        format: 'json'
      });
      if (mine !== chosen.current) return;
      setPorts(prev => prev || firstPort(JSON.parse(text), forKind));
    } catch {
      // No suggestion; the field stays as it is.
    }
  };
  const choose = async (value: string, forKind: Kind = kind, inNamespace: string = namespace) => {
    setName(value);
    await suggestPorts(value, forKind, inNamespace);
  };

  // Asked again from another pod or Service (the tab is one per cluster): the form follows, in the same render.
  const startKey = start ? `${start.resource}/${start.namespace}/${start.name}` : '';
  const [followedStart, setFollowedStart] = useState(startKey);
  if (followedStart !== startKey) {
    setFollowedStart(startKey);
    if (start) {
      setKind(start.resource === 'pods' ? 'pod' : 'service');
      setNamespace(start.namespace ?? '');
      setName(start.name);
      setPorts('');
    }
  }
  // The port it suggests is read from the cluster, on mount and for each different object.
  const suggestForStart = useEffectEvent(() => {
    if (start) {
      // Run inside an async closure: the field is filled after the read, not during the effect.
      void (async () =>
        suggestPorts(
          start.name,
          start.resource === 'pods' ? 'pod' : 'service',
          start.namespace ?? ''
        ))();
    }
  });
  useEffect(() => {
    suggestForStart();
  }, [startKey]);

  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    if (!clusterId) return;
    const [now, keep] = await Promise.all([
      kubeApi.forwardList({ id: clusterId }).catch(() => [] as KubeActiveForward[]),
      kubeApi.forwardSavedList({ id: clusterId }).catch(() => [] as KubeSavedForward[])
    ]);
    if (mine !== latest.current) return;
    setActive(now);
    setSaved(keep);
  }, [clusterId]);
  useEffect(() => {
    void refresh();
    // A forward has no caller to hand an error to: what the cluster said about a connection is read from the list.
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, PROBLEM_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [refresh]);

  // What can be forwarded to: the Services or pods of the namespace.
  useEffect(() => {
    if (!clusterId || !namespace) return;
    let current = true;
    kubeApi
      .listResources({
        id: clusterId,
        key: { group: '', version: 'v1', resource: kind === 'service' ? 'services' : 'pods' },
        namespace,
        limit: 500
      })
      .then(table => {
        if (current) setNames(table.refs.map(r => r.name));
      })
      .catch(() => {
        if (current) setNames([]);
      });
    return () => {
      current = false;
    };
  }, [clusterId, kind, namespace]);

  const typed = () => {
    const parsed = parseForwardPairs(ports);
    if (parsed.error) {
      setError(parsed.error);
      return null;
    }
    if (!namespace || !name) {
      setError('Choose what to forward to.');
      return null;
    }
    setError('');
    return { target: { namespace, kind, name } as KubeForwardTarget, pairs: parsed.pairs };
  };

  const open = async (target: KubeForwardTarget, pairs: KubeSavedForward['pairs']) => {
    setBusy(true);
    setError('');
    try {
      await kubeApi.forwardOpen({ id: clusterId, target, pairs });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const keep = async () => {
    const form = typed();
    if (!form) return;
    const label = await hostDialogs.prompt({
      title: 'Keep this forward',
      message: 'Name it, to start it again later.',
      promptDefaultValue: `${name} ${ports}`.trim(),
      confirmText: 'Keep'
    });
    if (!label?.trim()) return;
    try {
      await kubeApi.forwardSavedSave({ id: clusterId, forward: { name: label.trim(), ...form } });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  // A forward whose pod has nothing listening, or whose tunnel failed, is listed apart: it is open but not working.
  const troubled = active.filter(f => f.problem);
  const running = active.filter(f => !f.problem);

  const renderForward = (f: KubeActiveForward) => (
    <div
      key={f.forwardId}
      className="border-border bg-bg-surface mb-2 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2"
    >
      <span className="text-text-primary text-xs font-medium">{targetText(f.target)}</span>
      <div className="flex flex-wrap gap-2">
        {f.pairs.map(p => (
          <span key={p.local} className="flex items-center gap-1 font-mono text-xs">
            <span className="text-text-primary">127.0.0.1:{p.local}</span>
            <span className="text-text-muted">→ {p.remote}</span>
            <Button
              size="sm"
              variant="icon"
              aria-label={`Open port ${p.local} in the browser`}
              title="Open in the browser"
              icon={<ExternalLink size={12} />}
              onClick={() =>
                void kubeApi
                  .forwardOpenBrowser({
                    id: clusterId,
                    forwardId: f.forwardId,
                    port: p.local
                  })
                  .catch(err => setError(errorMessage(err)))
              }
            />
          </span>
        ))}
      </div>
      <Button
        size="sm"
        className="ml-auto"
        icon={<Square size={12} />}
        onClick={() =>
          void kubeApi
            .forwardClose({ id: clusterId, forwardId: f.forwardId })
            .then(refresh)
            .catch(err => setError(errorMessage(err)))
        }
      >
        Stop
      </Button>
      {f.problem && (
        <span role="alert" className="text-warning basis-full text-[11px]">
          {f.problem}
        </span>
      )}
    </div>
  );

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col overflow-auto">
      <div className="border-border border-b p-3">
        <div className="mb-2 flex flex-wrap items-end gap-2">
          <div className="w-28">
            <Select
              size="sm"
              label="Forward to"
              value={kind}
              onChange={e => {
                setKind(e.target.value as Kind);
                setName('');
              }}
              options={[
                { value: 'service', label: 'Service' },
                { value: 'pod', label: 'Pod' }
              ]}
            />
          </div>
          <div className="w-44">
            <Select
              size="sm"
              label="Namespace"
              value={namespace}
              onChange={e => {
                setNamespace(e.target.value);
                setName('');
              }}
              options={namespaces.map(n => ({ value: n, label: n }))}
            />
          </div>
          <div className="w-56">
            <Combobox
              size="sm"
              label="Name"
              value={name}
              onChange={v => void choose(v)}
              options={names.map(n => ({ value: n, label: n }))}
              placeholder={kind === 'service' ? 'Choose a Service…' : 'Choose a pod…'}
            />
          </div>
          <div className="w-56">
            <Input
              size="sm"
              label="Ports"
              value={ports}
              onChange={e => setPorts(e.target.value)}
              placeholder="8080:80, :9000, 5432:postgres"
              aria-describedby="forward-ports-hint"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            icon={<Play size={12} />}
            onClick={() => {
              const form = typed();
              if (form) void open(form.target, form.pairs);
            }}
          >
            Start
          </Button>
          <Button size="sm" onClick={() => void keep()}>
            Keep…
          </Button>
        </div>
        <div id="forward-ports-hint" className="text-text-muted text-[11px]">
          Ports are written here:there; leave “here” empty for any free port. These listen on
          127.0.0.1 only, but any program on this computer can connect to them while they run.
        </div>
      </div>

      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {error}
        </div>
      )}

      {troubled.length > 0 && (
        <section className="p-3 pb-0">
          <h3 className="text-warning mb-2 text-xs font-medium">Problem ({troubled.length})</h3>
          {troubled.map(renderForward)}
        </section>
      )}

      <section className="p-3">
        <h3 className="text-text-secondary mb-2 text-xs font-medium">Running</h3>
        {running.length === 0 && (
          <div className="text-text-muted text-xs">
            {troubled.length === 0
              ? 'Nothing is being forwarded.'
              : 'Nothing else is being forwarded.'}
          </div>
        )}
        {running.map(renderForward)}
      </section>

      <section className="p-3 pt-0">
        <h3 className="text-text-secondary mb-2 text-xs font-medium">Kept on this device</h3>
        {saved.length === 0 && <div className="text-text-muted text-xs">Nothing is kept yet.</div>}
        {saved.map(f => (
          <div
            key={f.id}
            className="border-border bg-bg-surface mb-2 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2"
          >
            <span className="text-text-primary text-xs font-medium">{f.name}</span>
            <span className="text-text-muted font-mono text-xs">
              {targetText(f.target)} · {formatForwardPairs(f.pairs)}
            </span>
            <div className="ml-auto flex gap-2">
              <Button
                size="sm"
                icon={<Play size={12} />}
                disabled={busy}
                onClick={() => void open(f.target, f.pairs)}
              >
                Start
              </Button>
              <Button
                size="sm"
                variant="icon"
                aria-label={`Forget ${f.name}`}
                icon={<Trash2 size={12} />}
                onClick={() =>
                  void kubeApi
                    .forwardSavedRemove({ id: clusterId, forwardId: f.id })
                    .then(refresh)
                    .catch(err => setError(errorMessage(err)))
                }
              />
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
