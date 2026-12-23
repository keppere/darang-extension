import type {
  KubeClusterConfig,
  KubeContextInfo,
  KubeCredentialSource
} from '@ext/kubernetes/shared/types';

/**
 * A Kubernetes cluster being edited. The kubeconfig itself never lives here once it has been read: main
 * holds it behind `handle`, and the dialog only keeps the metadata of its contexts.
 */
export interface KubeDraft {
  /**
   * The id the cluster saves under: allocated when the first kubeconfig is read, so a credential plugin
   * approved while testing is still approved after saving. The saved id when editing.
   */
  id: string;
  source: 'paste' | 'file';
  /** The pasted text, until it has been read. */
  pasted: string;
  /** The file chosen, until it has been read. */
  filePath: string;
  /** Main's hold on the parsed kubeconfig. Empty until read, and when editing without replacing it. */
  handle: string;
  sourceLabel: string;
  contexts: KubeContextInfo[];
  /** The context this connection is for. */
  contextName: string;
  /** '' follows the importer's choice for the context. */
  credentialSource: KubeCredentialSource | '';
  defaultNamespace: string;
  /** null follows the environment: production starts read-only. */
  readOnly: boolean | null;
  /** The saved cluster being edited: what it shows until a kubeconfig is replaced. */
  saved?: KubeClusterConfig;
}
