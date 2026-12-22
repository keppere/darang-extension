import type { FieldPath, FieldType } from './form';

/** One setting of a custom resource that has a control in the form. */
export interface CrField {
  path: FieldPath;
  label: string;
  type: FieldType;
  options?: string[];
  help?: string;
  placeholder?: string;
}

/** A small change the resource's own tooling would make: a patch of annotations, labels or spec. */
export interface CrAction {
  id: string;
  label: string;
  /** Shown while asking for confirmation. */
  describe: string;
  /** What to patch, given the object as it is now. */
  patch: (object: Record<string, unknown>, now: Date) => Record<string, unknown>;
  /** Whether it makes sense for the object as it is now (Suspend when running, Resume when suspended). */
  when?: (object: Record<string, unknown>) => boolean;
}

export interface CrEditor {
  group: string;
  kind: string;
  /** What the form is called. */
  title: string;
  fields: CrField[];
  actions: CrAction[];
}

type Obj = Record<string, unknown>;
const spec = (o: Obj): Obj => (o.spec && typeof o.spec === 'object' ? (o.spec as Obj) : {});
const suspended = (o: Obj) => spec(o).suspend === true;

const FLUX_ACTIONS: CrAction[] = [
  {
    id: 'reconcile',
    label: 'Reconcile now',
    describe: 'Asks Flux to reconcile this object now.',
    patch: (_o, now) => ({
      metadata: { annotations: { 'reconcile.fluxcd.io/requestedAt': now.toISOString() } }
    })
  },
  {
    id: 'suspend',
    label: 'Suspend',
    describe: 'Flux stops reconciling this object until it is resumed.',
    patch: () => ({ spec: { suspend: true } }),
    when: o => !suspended(o)
  },
  {
    id: 'resume',
    label: 'Resume',
    describe: 'Flux starts reconciling this object again.',
    patch: () => ({ spec: { suspend: false } }),
    when: suspended
  }
];

const FLUX_COMMON: CrField[] = [
  { path: ['spec', 'interval'], label: 'Interval', type: 'text', placeholder: '10m' },
  { path: ['spec', 'suspend'], label: 'Suspended', type: 'boolean' }
];

/**
 * Forms for the custom resources people edit most. Each is a list of fields over the object's YAML (the same text
 * the editor holds, so Review and Apply are the editor's own) and a few quick actions. Any other custom resource is
 * YAML, as before.
 */
export const CR_EDITORS: CrEditor[] = [
  {
    group: 'cert-manager.io',
    kind: 'Certificate',
    title: 'Certificate',
    fields: [
      {
        path: ['spec', 'secretName'],
        label: 'Secret name',
        type: 'text',
        help: 'Where the certificate is stored.'
      },
      { path: ['spec', 'commonName'], label: 'Common name', type: 'text' },
      {
        path: ['spec', 'dnsNames'],
        label: 'DNS names',
        type: 'list',
        help: 'Separated by commas.'
      },
      { path: ['spec', 'duration'], label: 'Duration', type: 'text', placeholder: '2160h' },
      { path: ['spec', 'renewBefore'], label: 'Renew before', type: 'text', placeholder: '360h' },
      { path: ['spec', 'issuerRef', 'name'], label: 'Issuer', type: 'text' },
      {
        path: ['spec', 'issuerRef', 'kind'],
        label: 'Issuer kind',
        type: 'select',
        options: ['Issuer', 'ClusterIssuer']
      }
    ],
    actions: []
  },
  ...['Issuer', 'ClusterIssuer'].map<CrEditor>(kind => ({
    group: 'cert-manager.io',
    kind,
    title: kind,
    fields: [
      { path: ['spec', 'acme', 'email'], label: 'ACME email', type: 'text' },
      { path: ['spec', 'acme', 'server'], label: 'ACME server', type: 'text' },
      {
        path: ['spec', 'acme', 'privateKeySecretRef', 'name'],
        label: 'Account key Secret',
        type: 'text'
      }
    ],
    actions: []
  })),
  {
    group: 'argoproj.io',
    kind: 'Application',
    title: 'Argo CD application',
    fields: [
      { path: ['spec', 'project'], label: 'Project', type: 'text' },
      { path: ['spec', 'source', 'repoURL'], label: 'Repository', type: 'text' },
      {
        path: ['spec', 'source', 'targetRevision'],
        label: 'Revision',
        type: 'text',
        placeholder: 'HEAD'
      },
      { path: ['spec', 'source', 'path'], label: 'Path', type: 'text' },
      { path: ['spec', 'destination', 'namespace'], label: 'Namespace', type: 'text' }
    ],
    actions: [
      {
        id: 'refresh',
        label: 'Refresh',
        describe: 'Asks Argo CD to compare the repository with the cluster again.',
        patch: () => ({ metadata: { annotations: { 'argocd.argoproj.io/refresh': 'normal' } } })
      },
      {
        id: 'hard-refresh',
        label: 'Hard refresh',
        describe: 'Asks Argo CD to compare again without its cache.',
        patch: () => ({ metadata: { annotations: { 'argocd.argoproj.io/refresh': 'hard' } } })
      }
    ]
  },
  {
    group: 'kustomize.toolkit.fluxcd.io',
    kind: 'Kustomization',
    title: 'Flux Kustomization',
    fields: [
      ...FLUX_COMMON,
      { path: ['spec', 'path'], label: 'Path', type: 'text' },
      {
        path: ['spec', 'prune'],
        label: 'Prune',
        type: 'boolean',
        help: 'Remove what the source no longer has.'
      },
      { path: ['spec', 'sourceRef', 'name'], label: 'Source', type: 'text' }
    ],
    actions: FLUX_ACTIONS
  },
  {
    group: 'helm.toolkit.fluxcd.io',
    kind: 'HelmRelease',
    title: 'Flux HelmRelease',
    fields: [
      ...FLUX_COMMON,
      { path: ['spec', 'chart', 'spec', 'chart'], label: 'Chart', type: 'text' },
      { path: ['spec', 'chart', 'spec', 'version'], label: 'Chart version', type: 'text' }
    ],
    actions: FLUX_ACTIONS
  },
  {
    group: 'source.toolkit.fluxcd.io',
    kind: 'GitRepository',
    title: 'Flux GitRepository',
    fields: [
      ...FLUX_COMMON,
      { path: ['spec', 'url'], label: 'URL', type: 'text' },
      { path: ['spec', 'ref', 'branch'], label: 'Branch', type: 'text' }
    ],
    actions: FLUX_ACTIONS
  }
];

/** The form for an object, by its API group and kind; Flux's and cert-manager's groups carry versions in names. */
export function crEditorFor(ref: { group: string; kind?: string }): CrEditor | undefined {
  return CR_EDITORS.find(e => e.group === ref.group && e.kind === ref.kind);
}
