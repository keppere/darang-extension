import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { httpShared } from '../shared';
import { httpKindCore } from '../shared/kindCore';

export const httpMain = defineMainExtension({
  kind: 'connection-kind',
  manifest,
  core: httpKindCore,
  // Loaded here, not at module scope: the registration list must load in plain Node (registry.test.ts), and the
  // handlers reach the sealed store, which needs Electron.
  async activate(ctx) {
    ctx.shared.register(httpShared);
    const [{ registerHttpHandlers }, { createMainEngine }] = await Promise.all([
      import('./handlers'),
      import('./mainEngine')
    ]);
    const engine = createMainEngine(ctx);
    const { cancelAll } = registerHttpHandlers(ctx.ipc, engine);
    ctx.sessions.onCloseAll(() => {
      cancelAll();
      engine.close();
    });
  }
});
