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
      { registerFolderHandlers },
      { LiveSends },
      { broadcast },
      { registerMockHandlers }
    ] = await Promise.all([
      import('./handlers'),
      import('./mainEngine'),
      import('./environmentStore'),
      import('./ai/httpAccess'),
      import('./ai/httpTools'),
      import('./folder/folderHandlers'),
      import('./liveSends'),
      import('@host/main/ipcEvents'),
      import('./mock/mockHandlers')
    ]);
    const liveSends = new LiveSends(change => broadcast('http:live-changed', change));
    const engine = createMainEngine({ ...ctx, onLive: notice => liveSends.notice(notice) });
    const { cancelAll, runner } = registerHttpHandlers(ctx.ipc, engine, liveSends, () =>
      ctx.workers.fork('http-scripts-worker')
    );
    registerFolderHandlers(ctx.ipc, engine);
    const mocks = registerMockHandlers(ctx.ipc, () => ctx.workers.fork('http-mock-worker'));
    ctx.ai.registerAccess('http', id =>
      openHttpAccess({ listEnvironments, runner, live: liveSends, engine }, id)
    );
    ctx.ai.registerTools(httpTools, HTTP_PROMPT_HINT);
    ctx.sessions.onCloseAll(() => {
      cancelAll();
      mocks.closeAll();
      engine.close();
    });
  }
});
