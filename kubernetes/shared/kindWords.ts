import type { RemoteKindWords } from '@host/shared/remoteKinds';

/** Kubernetes clusters, as the assistant names them. */
export const KUBE_KIND_WORDS: RemoteKindWords = {
  label: 'cluster',
  noun: 'cluster',
  userStep: 'Ask the user to open this cluster once in Darang, then try again.',
  tabKindPrefix: 'kube'
};
