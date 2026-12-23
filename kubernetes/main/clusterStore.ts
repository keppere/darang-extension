import type { DbEnvironment } from '@shared/types/connection.types';
import {
  KUBE_CONNECTION_KIND,
  type KubeClusterConfig,
  type KubeClusterDraft
} from '@ext/kubernetes/shared/types';
import { toStoredKeyPath } from '@host/main/keyPath';
import {
  buildMinimalConfig,
  describeContexts,
  describeMinimal,
  type KubeconfigFiles
} from './kubeconfig';
import type { ImportSessions } from './importSessions';

/**
 * What is sealed in a cluster row's payload, besides the columns (`id`, `name`) and the
 * projects. `kubeconfig` is credentials; nothing in this object but its metadata may reach
 * the renderer (see {@link toClusterConfig}).
 */
export interface KubeClusterFields {
  /** A standalone kubeconfig for exactly one context, every file reference inlined. */
  kubeconfig: string;
  contextName: string;
  /** `~`-relative path of the file to re-read on connect. The sealed copy stays as the fallback. */
  linkedFile?: string;
  defaultNamespace?: string;
  readOnly: boolean;
  color?: string;
  environment?: DbEnvironment;
  includeInDefault?: boolean;
}

const ENVIRONMENTS: readonly string[] = ['development', 'staging', 'production'];
/** A namespace is a DNS-1123 label. */
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

export function validateDraft(draft: KubeClusterDraft): void {
  if (!draft.name?.trim()) throw new Error('Give the cluster a name.');
  if (draft.name.trim().length > 100) throw new Error('That name is too long.');
  const ns = draft.defaultNamespace?.trim();
  if (ns && !NAMESPACE.test(ns)) throw new Error(`"${ns}" is not a valid namespace name.`);
  if (draft.environment && !ENVIRONMENTS.includes(draft.environment)) {
    throw new Error(`Unknown environment "${draft.environment}".`);
  }
}

export interface BuiltCluster {
  fields: KubeClusterFields;
  /** A loopback API server (kind, k3d): this row stays on this device. */
  localOnly: boolean;
  /** True when the credentials were replaced, so earlier plugin approvals no longer describe them. */
  credentialsReplaced: boolean;
  warnings: string[];
}

/**
 * The sealed fields for a draft: from the import it names when it has one, otherwise
 * carried over from the saved cluster. A new cluster has to bring an import.
 */
export function buildCluster(
  draft: KubeClusterDraft,
  sessions: Pick<ImportSessions, 'get'>,
  existing: KubeClusterFields | undefined,
  files?: Pick<KubeconfigFiles, 'readFile' | 'home'>
): BuiltCluster {
  validateDraft(draft);
  const warnings: string[] = [];
  let kubeconfig: string;
  let contextName: string;
  let linkedFile: string | undefined = existing?.linkedFile;
  const importing = !!draft.import;

  if (draft.import) {
    const session = sessions.get(draft.import.handle);
    const opts = { fromFile: session.fromFile, baseDir: session.baseDir };
    const info = describeContexts(session.doc, opts).find(
      c => c.contextName === draft.import!.contextName
    );
    if (!info) {
      throw new Error(`The kubeconfig has no context named "${draft.import.contextName}".`);
    }
    const minimal = buildMinimalConfig(session.doc, info.contextName, opts, files);
    warnings.push(...minimal.warnings);
    kubeconfig = minimal.yaml;
    contextName = info.contextName;
    const wantsLink = (draft.credentialSource ?? info.credentialSource) === 'linked';
    if (wantsLink && !session.path) {
      throw new Error('Only a kubeconfig chosen from a file can be linked to it.');
    }
    linkedFile = wantsLink && session.path ? toStoredKeyPath(session.path, files?.home) : undefined;
  } else {
    if (!existing) throw new Error('Choose a kubeconfig to create the cluster from.');
    kubeconfig = existing.kubeconfig;
    contextName = existing.contextName;
    if (draft.credentialSource === 'sealed') linkedFile = undefined;
    if (draft.credentialSource === 'linked' && !linkedFile) {
      throw new Error('This cluster was not imported from a file, so there is nothing to link to.');
    }
  }

  const environment = draft.environment ?? existing?.environment;
  // An edit that does not resend the namespace keeps it; sending an empty one clears it.
  const namespace =
    draft.defaultNamespace !== undefined
      ? draft.defaultNamespace.trim() || undefined
      : existing?.defaultNamespace;
  const fields: KubeClusterFields = {
    kubeconfig,
    contextName,
    ...(linkedFile ? { linkedFile } : {}),
    ...(namespace ? { defaultNamespace: namespace } : {}),
    // Production starts read-only; once the user has chosen, their choice stands.
    readOnly: draft.readOnly ?? existing?.readOnly ?? environment === 'production',
    ...(draft.color !== undefined
      ? { color: draft.color || undefined }
      : existing?.color
        ? { color: existing.color }
        : {}),
    ...(environment ? { environment } : {}),
    ...(draft.includeInDefault !== undefined
      ? { includeInDefault: draft.includeInDefault }
      : existing?.includeInDefault !== undefined
        ? { includeInDefault: existing.includeInDefault }
        : {})
  };
  return {
    fields,
    localOnly: isLocalOnlyCluster({ kubeconfig } as KubeClusterFields),
    credentialsReplaced: importing,
    warnings
  };
}

/**
 * Whether a saved cluster must stay on this device: its API server is the loopback interface, so
 * the same row on another machine would name a different (or no) cluster.
 */
export function isLocalOnlyCluster(fields: KubeClusterFields): boolean {
  try {
    return describeMinimal(fields.kubeconfig).loopback;
  } catch {
    return false;
  }
}

/** A saved cluster as the renderer may see it: metadata from the kubeconfig, never the kubeconfig. */
export function toClusterConfig(
  row: { id: string; name: string; projects?: Array<{ id: string; name: string }> },
  fields: KubeClusterFields
): KubeClusterConfig {
  const info = describeMinimal(fields.kubeconfig);
  return {
    id: row.id,
    name: row.name,
    kind: KUBE_CONNECTION_KIND,
    contextName: fields.contextName,
    serverUrl: info.serverUrl,
    authKind: info.authKind,
    ...(info.exec ? { exec: info.exec } : {}),
    insecureSkipTlsVerify: info.insecureSkipTlsVerify,
    credentialSource: fields.linkedFile ? 'linked' : 'sealed',
    ...(fields.linkedFile ? { linkedFile: fields.linkedFile } : {}),
    ...((fields.defaultNamespace ?? info.namespace)
      ? { defaultNamespace: fields.defaultNamespace ?? info.namespace }
      : {}),
    readOnly: fields.readOnly,
    projects: row.projects ?? [],
    color: fields.color,
    environment: fields.environment,
    includeInDefault: fields.includeInDefault
  };
}

/** What `kube:list` returns for a row it could not open. */
export function lockedCluster(row: {
  id: string;
  name: string;
  projects?: Array<{ id: string; name: string }>;
}): KubeClusterConfig {
  return {
    id: row.id,
    name: row.name,
    kind: KUBE_CONNECTION_KIND,
    contextName: '',
    serverUrl: '',
    authKind: 'none',
    insecureSkipTlsVerify: false,
    credentialSource: 'sealed',
    readOnly: true,
    projects: row.projects ?? [],
    decryptionRequired: true
  };
}
