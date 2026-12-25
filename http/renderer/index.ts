import { defineRendererExtension } from '@host/renderer/define';
import type { KindRendererPack } from '@host/renderer/kindPacks';
import { manifest } from '../manifest';
import { httpKindCore } from '../shared/kindCore';
import { environmentConnectionKind } from './connection/environmentConnectionKind';
import { registerCollections } from './collections/registerCollections';
import { httpConnectionInput } from './connection/httpConnectionInput';
import { environmentItems } from './environmentItems';
import { environmentHomeResource } from './home/environmentHomeResource';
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
  settingsPages: [],
  appWindows: {}
};

export const httpRenderer = defineRendererExtension({
  kind: 'connection-kind',
  manifest,
  pack: httpRendererPack,
  activate(ctx) {
    registerCollections(ctx);
    registerTransfers(ctx);
  }
});
