import { lazy, Suspense, type ComponentType } from 'react';
import { KeyRound, Layers, Link, Server, ShieldCheck } from 'lucide-react';
import { connectionsTunnelledThrough } from '@host/renderer/query';
import { throughCluster } from './throughCluster';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import { openKubeCluster } from '../openKubeCluster';
import { KubeClusterIcon } from '../kubeIcons';
import type { KubeClusterConfig, KubeConnectResult } from '@ext/kubernetes/shared/types';
import type { ConnectionTestResult, TestStep } from '@shared/types/connectionTest.types';
import type {
  ConnectionKind,
  DialogContext,
  Identity,
  SectionErrors,
  SectionProps
} from '@host/renderer/connectionDialog';
import type { KubeDraft } from './kubeDraft';

/**
 * The sections load when the dialog opens a cluster, not with the app: they are 16 kB of source nobody needs until
 * they add a cluster (the renderer entry chunk is watched, see `src/CLAUDE.md`).
 */
function lazySection(
  name:
    | 'KubeClusterSection'
    | 'KubeCredentialsSection'
    | 'KubeSafetySection'
    | 'KubeScopeSection'
    | 'KubeUsedBySection'
): ComponentType<SectionProps<KubeDraft>> {
  const Loaded = lazy(async () => ({
    default: (await import('./kubeSections'))[name] as ComponentType<SectionProps<KubeDraft>>
  }));
  return function LazyKubeSection(props) {
    return (
      <Suspense fallback={null}>
        <Loaded {...props} />
      </Suspense>
    );
  };
}
const KubeClusterSection = lazySection('KubeClusterSection');
const KubeCredentialsSection = lazySection('KubeCredentialsSection');
const KubeSafetySection = lazySection('KubeSafetySection');
const KubeScopeSection = lazySection('KubeScopeSection');
const KubeUsedBySection = lazySection('KubeUsedBySection');

/** Where the cluster section leaves why the kubeconfig could not be read, for `test` below. */
export const READ_ERROR_KEY = 'kube:readError';

export const emptyKubeDraft = (): KubeDraft => ({
  id: '',
  source: 'paste',
  pasted: '',
  filePath: '',
  handle: '',
  sourceLabel: '',
  contexts: [],
  contextName: '',
  credentialSource: '',
  defaultNamespace: '',
  readOnly: null
});

/** A saved cluster, ready to edit: it keeps its credentials until a kubeconfig is read again. */
export function kubeFromCluster(cluster: KubeClusterConfig): {
  draft: KubeDraft;
  identity: Identity;
} {
  return {
    draft: {
      ...emptyKubeDraft(),
      id: cluster.id,
      contextName: cluster.contextName,
      sourceLabel: cluster.linkedFile ?? 'Saved kubeconfig',
      credentialSource: cluster.credentialSource,
      defaultNamespace: cluster.defaultNamespace ?? '',
      readOnly: cluster.readOnly,
      saved: cluster
    },
    identity: {
      name: cluster.name,
      environment: cluster.environment ?? 'development',
      color: cluster.color ?? ''
    }
  };
}

/** The context the draft is for, as the importer described it. */
export const selectedContext = (draft: KubeDraft) =>
  draft.contexts.find(c => c.contextName === draft.contextName);

/** What the draft's read-only switch comes to: an explicit choice, else production starts read-only. */
export const effectiveReadOnly = (draft: KubeDraft, identity: Identity): boolean =>
  draft.readOnly ?? identity.environment === 'production';

/** Text or a file the user gave that has not been read: it would be silently ignored in favour of the saved copy. */
const hasUnread = (draft: KubeDraft): boolean =>
  !draft.handle && (draft.source === 'paste' ? !!draft.pasted.trim() : !!draft.filePath.trim());

const looksLikeKubeconfig = (text: string): boolean =>
  /(?:apiVersion\s*:\s*v1|["']?kind["']?\s*:\s*["']?Config["']?)/.test(text) ||
  /["']?(?:clusters|contexts)["']?\s*:/.test(text);

function validate(draft: KubeDraft): SectionErrors {
  const errors: SectionErrors = {};
  if ((!draft.saved || hasUnread(draft)) && !draft.handle) {
    let kubeconfigError = 'Paste a kubeconfig or choose a file.';
    if (draft.source === 'paste') {
      if (draft.pasted.trim()) {
        kubeconfigError = looksLikeKubeconfig(draft.pasted)
          ? 'Read the kubeconfig first.'
          : 'That is not a kubeconfig. Paste the contents of a kubeconfig file, or choose the file.';
      }
    } else if (draft.filePath) {
      kubeconfigError = 'Read the kubeconfig first.';
    }
    errors.cluster = { kubeconfig: kubeconfigError };
  } else if (!draft.contextName) {
    errors.cluster = { context: 'Choose which context this cluster is.' };
  }
  const ns = draft.defaultNamespace.trim();
  if (ns && !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(ns)) {
    errors.scope = { defaultNamespace: 'A namespace is lowercase letters, digits and dashes.' };
  }
  return errors;
}

/** The staged result in the dialog's shape. A step that needs approval is a failure with a way forward. */
function toTestResult(result: KubeConnectResult): ConnectionTestResult {
  const idOf = (step: KubeConnectResult['steps'][number]): TestStep['id'] =>
    step.id === 'config' ? 'kubeconfig' : step.id;
  const steps: TestStep[] = result.steps.map(step => ({
    id: idOf(step),
    label: step.label,
    state:
      step.state === 'skipped'
        ? 'skipped'
        : step.state === 'ok' || step.state === 'warn'
          ? 'ok'
          : 'failed'
  }));
  const failed = result.steps.find(s => s.state === 'error' || s.state === 'needs-approval');
  const warnings = result.steps.filter(s => s.state === 'warn').map(s => s.detail);
  return {
    success: result.ok,
    steps,
    ...(result.serverVersion ? { serverVersion: result.serverVersion } : {}),
    ...(result.ok && warnings.length ? { note: warnings.join(' ') } : {}),
    ...(!result.ok
      ? {
          error: result.pendingExec
            ? `${[result.pendingExec.command, ...result.pendingExec.args].join(' ')} has to be approved first. Review it under Credentials.`
            : (failed?.detail ?? 'Could not connect to the cluster.')
        }
      : {})
  };
}

async function test(draft: KubeDraft, _identity: Identity, ctx: DialogContext) {
  // `configId` can be an empty string for a new connection, which `??` would keep.
  const id = ctx.configId || draft.id;
  if ((!draft.saved || hasUnread(draft)) && !draft.handle) {
    // The reason it could not be read, if it could not: that is the answer, not "try again".
    const unreadable = ctx.cache.get<string>(READ_ERROR_KEY);
    if (unreadable) throw new Error(unreadable);
    if (draft.source === 'paste' && draft.pasted.trim() && !looksLikeKubeconfig(draft.pasted)) {
      throw new Error(
        'That is not a kubeconfig. Paste the contents of a kubeconfig file, or choose the file.'
      );
    }
    throw new Error(
      draft.pasted.trim() || draft.filePath
        ? 'The kubeconfig is still being read. Try again in a moment.'
        : 'Read a kubeconfig first.'
    );
  }
  if (!id) throw new Error('Read a kubeconfig first.');
  if (draft.handle && !draft.contextName) {
    throw new Error('This kubeconfig has no context to connect to. Add one with kubectl config.');
  }
  const result = await kubeApi.test({
    id,
    ...(draft.handle ? { import: { handle: draft.handle, contextName: draft.contextName } } : {})
  });
  ctx.cache.set('kube:pendingExec', result.pendingExec ?? null);
  return toTestResult(result);
}

async function save(draft: KubeDraft, identity: Identity, ctx: DialogContext): Promise<string> {
  const store = useKubeStore.getState();
  const id = ctx.configId || draft.id || crypto.randomUUID();
  const common = {
    name: identity.name.trim(),
    environment: identity.environment,
    color: identity.color || undefined,
    defaultNamespace: draft.defaultNamespace.trim() || undefined,
    readOnly: effectiveReadOnly(draft, identity),
    ...(draft.credentialSource ? { credentialSource: draft.credentialSource } : {}),
    ...(draft.handle ? { import: { handle: draft.handle, contextName: draft.contextName } } : {})
  };
  if (ctx.configId) {
    await store.update({ id, ...common });
    return id;
  }
  const saved = await store.add({ id, ...common, projects: ctx.initialProjects });
  return saved.id;
}

export const KUBE_KIND: ConnectionKind<KubeDraft> & { id: 'kubernetes' } = {
  id: 'kubernetes',
  family: 'remote',
  label: 'Kubernetes',
  blurb: 'Browse resources, logs, shells',
  icon: size => <KubeClusterIcon size={size} />,
  primaryLabel: 'Save and open',
  productionHint:
    'Production: starts read-only, and a shell or a change asks you to type the cluster name first.',
  empty: emptyKubeDraft,
  emptyIdentity: () => ({ name: '', environment: 'development', color: '' }),
  suggestName: draft => draft.contextName || undefined,
  sections: [
    { id: 'cluster', label: 'Cluster', icon: Server, Component: KubeClusterSection },
    {
      id: 'credentials',
      label: 'Credentials',
      icon: KeyRound,
      Component: KubeCredentialsSection,
      summary: draft => {
        const context = selectedContext(draft);
        return (context?.authKind ?? draft.saved?.authKind)?.replace('-', ' ');
      },
      attention: draft =>
        (selectedContext(draft)?.insecureSkipTlsVerify ?? draft.saved?.insecureSkipTlsVerify)
          ? 'The certificate of this cluster is not checked.'
          : undefined
    },
    {
      id: 'scope',
      label: 'Scope',
      icon: Layers,
      Component: KubeScopeSection,
      summary: draft => draft.defaultNamespace.trim() || undefined
    },
    {
      id: 'safety',
      label: 'Safety',
      icon: ShieldCheck,
      Component: KubeSafetySection,
      summary: (draft, _ctx, identity) =>
        effectiveReadOnly(draft, identity) ? 'read-only' : 'writes on',
      attention: (draft, identity) =>
        identity.environment === 'production' && !effectiveReadOnly(draft, identity)
          ? 'A production cluster with read-only turned off.'
          : undefined
    },
    {
      id: 'usedby',
      label: 'Used by',
      icon: Link,
      Component: KubeUsedBySection,
      summary: (_draft, ctx) => {
        if (!ctx.configId) return undefined;
        const n = connectionsTunnelledThrough(throughCluster(ctx.configId)).length;
        return n ? String(n) : undefined;
      }
    }
  ],
  validate,
  sectionForStep: step =>
    step === 'plugin'
      ? 'credentials'
      : step === 'identity' || step === 'permissions'
        ? 'scope'
        : 'cluster',
  test,
  save,
  afterSave: id => {
    void openKubeCluster(id);
  }
};
