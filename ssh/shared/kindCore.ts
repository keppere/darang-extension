import type { KindCore } from '@host/shared/kinds/core';
import { sshAiActions, sshAiPromptLine, sshAiSettableSettings } from './ai';
import { SSH_KIND_WORDS } from './kindWords';
import { SSH_CONNECTION_KIND } from './types';

/** SSH hosts as every process knows them: first in the picker, a navigator root of their own. */
export const sshKindCore: KindCore = {
  id: SSH_CONNECTION_KIND,
  order: 10,
  words: SSH_KIND_WORDS,
  navigatorRoot: true,
  ai: {
    actions: sshAiActions,
    promptLine: sshAiPromptLine,
    settableSettings: sshAiSettableSettings
  },
  shellClassifiers: {}
};
