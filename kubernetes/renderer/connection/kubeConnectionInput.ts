import { createElement } from 'react';
import type { ConnectionKindInput } from '@host/renderer/connectionKinds';
import { KubeClusterIcon } from '../kubeIcons';
import { looksLikeKubeconfig } from './kubeconfigText';

/** Kubernetes' name and icon, and a pasted kubeconfig read as a new cluster. */
export const kubeConnectionInput: ConnectionKindInput = {
  label: 'Kubernetes',
  icon: px => createElement(KubeClusterIcon, { size: px }),
  detect: text =>
    looksLikeKubeconfig(text)
      ? { draft: { pasted: text }, description: 'A kubeconfig' }
      : undefined,
  aiDraftFields: { defaultNamespace: 'string', contextName: 'string', readOnly: 'boolean' }
};
