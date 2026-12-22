import { useState } from 'react';
import { Button, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { scopeOf, useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { confirmChange, sendChange } from '../changeObject';
import { withoutServerFields } from '../compare';
import { pickNamespace, useKubeNamespaces } from '../useKubeNamespaces';
import { KUBE_TEMPLATES } from '../templates';
import { YamlBox } from './YamlBox';
import { errorMessage } from '@shared/utils/errors';

/**
 * Make new objects from YAML (one or several documents), starting from a template or a blank page. "Check" asks the
 * server whether it would accept them and shows what they would become; nothing is created until Create.
 */
export function KubeCreateTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const scopes = useKubeStore(s => s.scope);
  // Where a new object lands: the namespace the person is looking at (the one chosen in a list), else the cluster's default.
  const activeNamespace = scopeOf(cluster, scopes);
  const namespaces = useKubeNamespaces(clusterId);
  const [chosenNamespace, setNamespace] = useState(tab.kubeToolArgs?.namespace ?? '');
  const [template, setTemplate] = useState(tab.kubeToolArgs?.template ?? 'deployment');
  // Until one is chosen, a new object lands in the namespace the person is looking at.
  const namespace = chosenNamespace || (pickNamespace(namespaces, activeNamespace) ?? '');
  // A template (or a new namespace) refills the page, unless the person has written their own.
  const [writtenText, setWrittenText] = useState<string | null>(null);
  const chosenTemplate = KUBE_TEMPLATES.find(t => t.id === template) ?? KUBE_TEMPLATES[0];
  const text = writtenText ?? chosenTemplate.yaml(namespace);
  const [checked, setChecked] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'check' | 'create' | null>(null);

  const send = async (dryRun: boolean) => {
    setError('');
    setMessage('');
    setBusy(dryRun ? 'check' : 'create');
    try {
      if (dryRun) {
        const result = await kubeApi.write({
          id: clusterId,
          action: { type: 'create', yaml: text, namespace: namespace || undefined, dryRun: true }
        });
        setChecked(result.yaml ? withoutServerFields(result.yaml) : '');
        setMessage(result.summary);
        return;
      }
      const asked = await confirmChange(clusterId, {
        title: 'Create these objects?',
        message: 'They are created in the cluster as written.',
        confirmText: 'Create'
      });
      if (!asked) return;
      const result = await sendChange(
        clusterId,
        { type: 'create', yaml: text, namespace: namespace || undefined, dryRun: false },
        asked.confirm
      );
      if (!result) return;
      setMessage(`${result.summary} They are in the Resources tree.`);
      setChecked('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <div className="w-48 shrink-0">
          <Select
            size="sm"
            aria-label="Template"
            value={template}
            onChange={e => {
              setTemplate(e.target.value);
              setWrittenText(null);
            }}
            options={KUBE_TEMPLATES.map(t => ({ value: t.id, label: t.label }))}
          />
        </div>
        <div className="w-44 shrink-0">
          <Select
            size="sm"
            aria-label="Namespace"
            value={namespace}
            onChange={e => setNamespace(e.target.value)}
            options={namespaces.map(n => ({ value: n, label: n }))}
            placeholder="Namespace"
          />
        </div>
        <span className="text-text-muted text-[11px]">
          Used for objects that do not name a namespace.
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            loading={busy === 'check'}
            disabled={!text.trim()}
            onClick={() => void send(true)}
          >
            Check
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={busy === 'create'}
            disabled={!text.trim() || cluster?.readOnly || busy !== null}
            title={cluster?.readOnly ? 'This cluster is read-only' : undefined}
            onClick={() => void send(false)}
          >
            Create
          </Button>
        </div>
      </div>
      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {error}
        </div>
      )}
      {message && (
        <div className="text-success border-border-subtle border-b px-4 py-1.5 text-xs">
          {message}
        </div>
      )}
      <div className={`grid min-h-0 flex-1 grid-cols-1 ${checked ? 'lg:grid-cols-2' : ''}`}>
        <div className="relative min-h-[200px]">
          <YamlBox
            label="Manifest"
            value={text}
            onChange={value => {
              setWrittenText(value);
            }}
          />
        </div>
        {checked && (
          <div className="border-border flex min-h-[200px] flex-col border-l">
            <div className="text-text-muted border-border-subtle border-b px-3 py-1 text-[11px]">
              What the server would make
            </div>
            <div className="relative min-h-0 flex-1">
              <YamlBox label="What the server would make" value={checked} readOnly />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
