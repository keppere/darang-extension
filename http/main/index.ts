import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { httpKindCore } from '../shared/kindCore';

export const httpMain = defineMainExtension({
  kind: 'connection-kind',
  manifest,
  core: httpKindCore,
  // Loaded here, not at module scope: the registration list must load in plain Node (registry.test.ts), and the
  // handlers reach the sealed store, which needs Electron.
  async activate(ctx) {
    const { registerHttpHandlers } = await import('./handlers');
    registerHttpHandlers(ctx.ipc);
  }
});
