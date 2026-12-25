import type { KindCore } from '@host/shared/kinds/core';
import { httpAiActions, httpAiPromptLine } from './ai';
import { HTTP_CONNECTION_KIND } from './environmentSummary';

/** HTTP environments as every process knows them: after SSH hosts and clusters, with no navigator root. */
export const httpKindCore: KindCore = {
  id: HTTP_CONNECTION_KIND,
  order: 30,
  words: {
    label: 'HTTP environment',
    noun: 'environment',
    userStep: 'Ask the user to open this environment in Darang and check it, then try again.',
    tabKindPrefix: 'http'
  },
  navigatorRoot: false,
  ai: { actions: httpAiActions, promptLine: httpAiPromptLine, settableSettings: [] },
  shellClassifiers: {}
};
