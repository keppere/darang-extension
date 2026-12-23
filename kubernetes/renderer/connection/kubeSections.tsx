import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Database, FileText, TriangleAlert } from 'lucide-react';
import { useConnectionsTunnelledThrough } from '@host/renderer/query';
import { throughCluster } from './throughCluster';
import { kubeApi } from '../kube.api';
import { Button, Input, SegmentedControl, Select, Toggle } from '@host/renderer/ui';
import type { KubeAuthKind, KubeContextInfo, KubeLocalConfig } from '@ext/kubernetes/shared/types';
import { READ_ERROR_KEY, effectiveReadOnly, selectedContext } from './kubeKind';
import type { SectionProps } from '@host/renderer/connectionDialog';
import type { KubeDraft } from './kubeDraft';
import { browseForFile, Note, Row, SectionHeading } from '@host/renderer/connectionDialog';
import { errorMessage } from '@shared/utils/errors';

type Props = SectionProps<KubeDraft>;

const AUTH_LABELS: Record<KubeAuthKind, string> = {
  exec: 'A credential plugin',
  'client-certificate': 'A client certificate',
  token: 'A token',
  'token-file': 'A token file',
  'auth-provider': 'A legacy auth provider',
  basic: 'A user name and password',
  none: 'No credentials'
};

const looksLikeConfig = (text: string) => /["']?kind["']?\s*:\s*["']?Config["']?/.test(text);

// ── Cluster ─────────────────────────────────────

type KubeconfigSource = { type: 'content'; content: string } | { type: 'file'; path: string };

export function KubeClusterSection({ draft, patch, errors, ctx }: Props) {
  // A kubeconfig named by the prefilled form is read on arrival, so it starts out reading.
  const [reading, setReading] = useState(
    () => draft.source === 'file' && !!draft.filePath && !draft.handle && !draft.saved
  );
  const [readError, setReadError] = useState('');
  const [local, setLocal] = useState<KubeLocalConfig[]>([]);
  /** Only the newest read may land: a paste still being parsed when the next one arrives is stale. */
  const latest = useRef(0);
  /** Typing waits for a pause; text that arrives whole (a paste, the picker's prefill) is read at once. */
  const typing = useRef(false);

  const readSource = async (source: KubeconfigSource) => {
    const mine = ++latest.current;
    ctx.cache.set(READ_ERROR_KEY, '');
    try {
      const preview = await kubeApi.importPreview(source);
      if (mine !== latest.current) return;
      const current =
        preview.contexts.find(c => c.contextName === draft.contextName) ??
        preview.contexts.find(c => c.isCurrent) ??
        preview.contexts[0];
      patch({
        handle: preview.handle,
        sourceLabel: preview.sourceLabel,
        contexts: preview.contexts,
        contextName: current?.contextName ?? '',
        // A pasted kubeconfig has no file to link to.
        credentialSource: source.type === 'content' ? 'sealed' : '',
        id: draft.id || crypto.randomUUID(),
        saved: undefined
      });
    } catch (err) {
      if (mine !== latest.current) return;
      patch({ handle: '', contexts: [], contextName: '' });
      setReadError(errorMessage(err));
      // For the Test button, which would otherwise only say the kubeconfig is "still being read".
      ctx.cache.set(READ_ERROR_KEY, errorMessage(err));
    } finally {
      if (mine === latest.current) setReading(false);
    }
  };

  const read = (source: KubeconfigSource) => {
    setReading(true);
    setReadError('');
    return readSource(source);
  };

  const readOnTrigger = useEffectEvent(read);
  // Once, when the section opens on an unread form: the kubeconfigs on this machine to pick
  // from, and the file named by the prefilled form, which is read on arrival.
  const openUnreadForm = useEffectEvent(() => {
    if (draft.saved || draft.handle) return;
    void kubeApi.detectLocal().then(setLocal, () => setLocal([]));
    if (draft.source === 'file' && draft.filePath) {
      void readSource({ type: 'file', path: draft.filePath });
    }
  });
  useEffect(() => {
    openUnreadForm();
  }, []);

  // A pasted kubeconfig is read when the typing stops (and straight away when it arrives whole).
  useEffect(() => {
    if (draft.source !== 'paste' || draft.handle || !draft.pasted.trim()) return;
    if (!looksLikeConfig(draft.pasted)) return;
    const wait = setTimeout(
      () => void readOnTrigger({ type: 'content', content: draft.pasted }),
      typing.current ? 400 : 0
    );
    return () => clearTimeout(wait);
  }, [draft.pasted, draft.source, draft.handle]);

  const context = selectedContext(draft);
  const saved = draft.saved;

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Cluster" />

      {saved ? (
        <>
          <div className="border-border-subtle bg-bg-elevated flex flex-col gap-1 rounded-md border p-3 text-sm">
            <div className="text-text-primary font-semibold">{saved.contextName}</div>
            <div className="text-text-muted font-mono text-xs">{saved.serverUrl}</div>
            <div className="text-text-secondary text-xs">
              {AUTH_LABELS[saved.authKind]}
              {saved.linkedFile ? ` · linked to ${saved.linkedFile}` : ' · saved copy'}
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            className="self-start"
            onClick={() => patch({ saved: undefined })}
          >
            Use a different kubeconfig…
          </Button>
        </>
      ) : (
        <>
          <SegmentedControl
            label="Kubeconfig"
            value={draft.source}
            onChange={source => patch({ source, handle: '', contexts: [], contextName: '' })}
            options={[
              { value: 'paste', label: 'Paste' },
              { value: 'file', label: 'Choose a file' }
            ]}
          />

          {draft.source === 'paste' ? (
            <Input
              label="Kubeconfig"
              multiline
              rows={7}
              value={draft.pasted}
              onChange={e => {
                typing.current = true;
                // Whatever is being read was for the old text.
                latest.current++;
                setReading(false);
                patch({ pasted: e.target.value, handle: '', contexts: [], contextName: '' });
              }}
              placeholder={'apiVersion: v1\nkind: Config\nclusters: …'}
              className="font-mono text-xs"
              spellCheck={false}
              error={errors.kubeconfig}
              hint="Certificates and tokens have to be inside it. To use files it names, choose the file instead."
            />
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    label="File"
                    value={draft.filePath}
                    onChange={e => {
                      latest.current++;
                      setReading(false);
                      patch({
                        filePath: e.target.value,
                        handle: '',
                        contexts: [],
                        contextName: ''
                      });
                    }}
                    onBlur={() =>
                      draft.filePath.trim() &&
                      !draft.handle &&
                      void read({ type: 'file', path: draft.filePath.trim() })
                    }
                    placeholder="~/.kube/config"
                    className="font-mono text-xs"
                    spellCheck={false}
                    error={errors.kubeconfig}
                  />
                </div>
                <Button
                  type="button"
                  onClick={async () => {
                    const path = await browseForFile();
                    if (!path) return;
                    patch({ filePath: path });
                    void read({ type: 'file', path });
                  }}
                >
                  Browse…
                </Button>
              </div>
              {local.length > 0 && !draft.handle && (
                <div className="flex flex-col gap-1">
                  <span className="text-text-muted text-xs">On this computer</span>
                  {local.map(file => (
                    <button
                      key={file.path}
                      type="button"
                      className="border-border-subtle hover:bg-bg-hover flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm"
                      onClick={() => {
                        patch({ filePath: file.path });
                        void read({ type: 'file', path: file.path });
                      }}
                    >
                      <FileText size={13} className="text-text-muted" />
                      <span className="font-mono text-xs">{file.label}</span>
                      <span className="text-text-muted ml-auto text-xs">
                        {file.contextCount} context{file.contextCount === 1 ? '' : 's'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {reading && <span className="text-text-muted text-xs">Reading…</span>}
          {readError && <Note tone="warning">{readError}</Note>}

          {draft.contexts.length > 0 && (
            <>
              <Select
                label={`Context (${draft.contexts.length} in ${draft.sourceLabel})`}
                value={draft.contextName}
                onChange={e => patch({ contextName: e.target.value, credentialSource: '' })}
                options={draft.contexts.map(c => ({ value: c.contextName, label: c.contextName }))}
                error={errors.context}
                hint="One connection is one context. Add the others as their own connections."
              />
              {context && <ContextSummary context={context} />}
            </>
          )}
        </>
      )}
    </div>
  );
}

function ContextSummary({ context }: { context: KubeContextInfo }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="border-border-subtle bg-bg-elevated flex flex-col gap-1 rounded-md border p-3 text-sm">
        <div className="text-text-muted font-mono text-xs">{context.serverUrl || 'No server'}</div>
        <div className="text-text-secondary text-xs">
          {context.userName ? `${context.userName} · ` : ''}
          {AUTH_LABELS[context.authKind]}
          {context.namespace ? ` · namespace ${context.namespace}` : ''}
        </div>
      </div>
      {context.loopback && (
        <Note>This cluster is on this computer, so it stays here and is not synced.</Note>
      )}
      {context.insecureSkipTlsVerify && (
        <Note tone="warning">
          This kubeconfig does not check the cluster&apos;s certificate. Anyone who can intercept
          the connection could read what you send.
        </Note>
      )}
    </div>
  );
}

// ── Credentials ─────────────────────────────────

export function KubeCredentialsSection({ draft, patch, ctx }: Props) {
  const context = selectedContext(draft);
  const saved = draft.saved;
  const authKind = context?.authKind ?? saved?.authKind;
  const exec = context?.exec ?? saved?.exec;
  const pending = ctx.cache.get<{ hash: string; command: string; args: string[] } | null>(
    'kube:pendingExec'
  );
  const [approving, setApproving] = useState(false);
  /** The plugin approved in this section: another context's plugin is another thing to approve. */
  const [approvedHash, setApprovedHash] = useState<string | null>(null);
  const loopback =
    context?.loopback ??
    (!!saved && /^https?:\/\/(localhost|127\.|\[::1\])/i.test(saved.serverUrl));
  const canLink = !!context && draft.source === 'file';
  const wanted =
    draft.credentialSource ||
    context?.credentialSource ||
    (saved?.linkedFile ? 'linked' : 'sealed');
  // Linking needs a file; a draft that cannot link shows (and saves) the sealed copy.
  const source = wanted === 'linked' && !canLink && !saved?.linkedFile ? 'sealed' : wanted;

  const approve = async () => {
    // The kubeconfig names the plugin, so it can be approved before any Test (which only finds out it is waiting).
    const hash = pending?.hash ?? exec?.hash;
    if (!hash) return;
    setApproving(true);
    try {
      await kubeApi.trustExec({
        id: ctx.configId || draft.id,
        hash,
        ...(draft.handle
          ? { import: { handle: draft.handle, contextName: draft.contextName } }
          : {})
      });
      ctx.cache.set('kube:pendingExec', null);
      setApprovedHash(hash);
    } finally {
      setApproving(false);
    }
  };

  if (!authKind) {
    return (
      <div className="flex flex-col gap-3">
        <SectionHeading title="Credentials" />
        <span className="text-text-muted text-xs">Read a kubeconfig first (under Cluster).</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Credentials" />
      <div className="text-text-secondary text-sm">{AUTH_LABELS[authKind]}</div>

      {exec && (
        <div className="border-border-subtle bg-bg-elevated flex flex-col gap-2 rounded-md border p-3">
          <div className="text-text-muted text-xs">This kubeconfig asks Darang to run</div>
          <code className="text-text-primary font-mono text-xs break-all">
            {[exec.command, ...exec.args].join(' ')}
          </code>
          <div className="text-text-muted text-xs">
            to get a login token. Darang runs it with a short environment and a time limit, and only
            after you approve it. Your answer is kept on this device and never synced.
          </div>
          {approvedHash !== (pending?.hash ?? exec.hash) && (
            <Button
              type="button"
              size="sm"
              className="self-start"
              loading={approving}
              onClick={approve}
            >
              Run it on this device
            </Button>
          )}
          {approvedHash === (pending?.hash ?? exec.hash) && (
            <span className="text-success text-xs">Approved. Test again.</span>
          )}
        </div>
      )}

      {context && context.referencedFiles.length > 0 && (
        <Note tone="warning">
          <div>These files are read, and their contents are saved with this cluster:</div>
          <ul className="m-0 mt-1 list-disc pl-4 font-mono">
            {context.referencedFiles.map(file => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </Note>
      )}

      <SegmentedControl
        label="Where the credentials come from"
        value={source}
        onChange={value => patch({ credentialSource: value })}
        options={[
          { value: 'sealed', label: 'Saved copy' },
          {
            value: 'linked',
            label: 'The file, then the saved copy',
            disabled: !canLink && !saved?.linkedFile
          }
        ]}
      />
      <span className="field__hint">
        {source === 'linked'
          ? `The file is read each time you connect, and the saved copy is used where it does not exist. ${context?.credentialNote ?? ''}`
          : loopback
            ? 'Encrypted with your master secret key and kept on this device: a cluster on this computer is not synced.'
            : 'Encrypted with your master secret key and synced to Darang Server, so this cluster opens on your other devices. The server cannot read it.'}
      </span>
      {!canLink && !saved?.linkedFile && (
        <span className="field__hint">Linking needs a kubeconfig chosen from a file.</span>
      )}
    </div>
  );
}

// ── Scope ───────────────────────────────────────

export function KubeScopeSection({ draft, patch, errors }: Props) {
  const context = selectedContext(draft);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Scope" />
      <Row>
        <div className="flex-1">
          <Input
            label="Namespace it opens on"
            value={draft.defaultNamespace}
            onChange={e => patch({ defaultNamespace: e.target.value })}
            placeholder={context?.namespace ?? 'All namespaces'}
            className="font-mono text-xs"
            spellCheck={false}
            error={errors.defaultNamespace}
            hint="Leave empty for all namespaces. You can change it any time from the cluster's Resources tab."
          />
        </div>
      </Row>
    </div>
  );
}

// ── Safety ──────────────────────────────────────

export function KubeSafetySection({ draft, patch, identity }: Props) {
  const readOnly = effectiveReadOnly(draft, identity);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Safety" />
      <Toggle
        label="Read-only"
        checked={readOnly}
        onChange={e => patch({ readOnly: e.target.checked })}
      />
      <span className="field__hint">
        Read-only refuses a shell in a pod and every change (apply, delete, scale, restart), in the
        background process and not only in the buttons.{' '}
        {identity.environment === 'production'
          ? 'Production clusters start read-only.'
          : 'Production clusters start read-only; this one is not marked Production.'}
      </span>
      {identity.environment === 'production' && !readOnly && (
        <Note tone="warning">
          <span className="flex items-center gap-1.5">
            <TriangleAlert size={13} /> Changes to a production cluster will ask you to type its
            name first.
          </span>
        </Note>
      )}
    </div>
  );
}

// ── Used by ─────────────────────────────────────

/** Database connections that reach their server through this cluster (their tunnel names it). */
export function KubeUsedBySection({ ctx }: Props) {
  const configId = ctx.configId;
  const match = useMemo(() => (configId ? throughCluster(configId) : undefined), [configId]);
  const through = useConnectionsTunnelledThrough(match);

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Used by" />
      <span className="field__hint -mt-2">
        Database connections that go through this cluster. Removing the cluster stops them from
        connecting.
      </span>
      {through.length === 0 ? (
        <div className="border-border-subtle text-text-muted rounded-md border border-dashed p-4 text-center text-xs">
          {ctx.isNew
            ? 'A new cluster isn’t used by anything yet.'
            : 'No database connection goes through this cluster.'}
        </div>
      ) : (
        <div className="border-border-subtle overflow-hidden rounded-md border">
          {through.map(c => (
            <div
              key={c.id}
              className="border-border-subtle flex items-center gap-2 border-b px-2.5 py-1.5 text-sm last:border-b-0"
            >
              <Database size={13} className="text-text-muted" /> {c.name}
              <span className="text-text-muted ml-auto font-mono text-xs">
                {c.tunnelTarget ?? ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
