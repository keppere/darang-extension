import { defineRendererExtension } from '@host/renderer/define';
import type { KindRendererPack } from '@host/renderer/kindPacks';
import { manifest } from '../manifest';
import '../shared/ai';
import { httpKindCore } from '../shared/kindCore';
import { environmentConnectionKind } from './connection/environmentConnectionKind';
import { registerBlocks } from './blocks/registerBlocks';
import { registerCollections } from './collections/registerCollections';
import { httpConnectionInput } from './connection/httpConnectionInput';
import { environmentItems } from './environmentItems';
import { environmentHomeResource } from './home/environmentHomeResource';
import { httpSettingsPage } from './httpSettingsPage';
import { registerFolders } from './folder/registerFolders';
import { httpLauncherKind } from './launcher/httpLauncherKind';
import { registerLive } from './live/registerLive';
import { registerMocks } from './mock/registerMocks';
import { registerRuns } from './run/registerRuns';
import { registerScripts } from './request/scripts/registerScripts';
import { environmentSidebarSection } from './sidebar/environmentSidebarSection';
import { registerTransfers } from './transfer/registerTransfers';

/** HTTP environments in the renderer: every surface the kind adds. */
export const httpRendererPack: KindRendererPack = {
  core: httpKindCore,
  input: httpConnectionInput,
  connectionKind: environmentConnectionKind,
  items: environmentItems,
  homeResource: environmentHomeResource,
  sidebarSection: environmentSidebarSection,
  launcher: httpLauncherKind,
  settingsPages: [httpSettingsPage],
  appWindows: {}
};

export const httpRenderer = defineRendererExtension({
  kind: 'connection-kind',
  manifest,
  pack: httpRendererPack,
  activate(ctx) {
    registerCollections(ctx);
    registerTransfers(ctx);
    registerRuns(ctx);
    registerMocks(ctx);
    registerBlocks(ctx);
    registerFolders(ctx);
    registerScripts(ctx);
    registerLive(ctx);
    ctx.aiActions.register('draft_http_request', {
      describe: ({ name, method, url }) =>
        `Write the request "${name}": ${method?.toUpperCase() ?? 'GET'} ${url}`,
      // It reaches host stores, which do not load in plain Node.
      run: async action => (await import('./httpAiActions')).runDraftHttpRequest(action)
    });
    ctx.aiActions.register('open_http_request', {
      describe: ({ requestId }) => (requestId ? 'Open an HTTP request' : 'Open a collection'),
      run: async action => (await import('./httpAiActions')).runOpenHttpRequest(action)
    });
  }
});
