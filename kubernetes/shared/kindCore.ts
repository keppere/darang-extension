import type { KindCore } from '@host/shared/kinds/core';
import { kubeAiActions, kubeAiPromptLine } from './ai';
import { assessKubectl } from './kubectlPolicy';
import { KUBE_KIND_WORDS } from './kindWords';

/** Kubernetes clusters as every process knows them: after SSH hosts; a cluster opens into its own sidebar section. */
export const kubeKindCore: KindCore = {
  id: 'kubernetes',
  order: 20,
  words: KUBE_KIND_WORDS,
  navigatorRoot: false,
  // Audit rows from before kinds were named by id say `kube`.
  legacyOperationKinds: ['kube'],
  ai: { actions: kubeAiActions, promptLine: kubeAiPromptLine, settableSettings: [] },
  shellClassifiers: { kubectl: assessKubectl }
};
