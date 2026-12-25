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
    const [
      { registerHttpHandlers },
      { createMainEngine },
      { listEnvironments },
      { openHttpAccess },
      { httpTools, HTTP_PROMPT_HINT },
      { registerFolderHandlers }
    ] = await Promise.all([
      import('./handlers'),
      import('./mainEngine'),
      import('./environmentStore'),
      import('./ai/httpAccess'),
      import('./ai/httpTools'),
      import('./folder/folderHandlers')
    ]);
    const engine = createMainEngine(ctx);
    const { cancelAll, runner } = registerHttpHandlers(ctx.ipc, engine, () =>
      ctx.workers.fork('http-scripts-worker')
    );
    registerFolderHandlers(ctx.ipc, engine);
    ctx.ai.registerAccess('http', id =>
      openHttpAccess({ listEnvironments, runner, discard: engine.discard }, id)
    );
    ctx.ai.registerTools(httpTools, HTTP_PROMPT_HINT);
    ctx.sessions.onCloseAll(() => {
      cancelAll();
      engine.close();
    });
  }
});
