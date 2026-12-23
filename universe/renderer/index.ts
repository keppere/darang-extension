import { createElement, lazy } from 'react';
import { Orbit } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import { manifest } from '../manifest';
import { universeShared } from '../shared';
import { createUniverseApp } from './universeApp';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    universe: Record<string, never>;
  }
}

const UniverseTab = lazy(() => import('./UniverseTab').then(m => ({ default: m.UniverseTab })));

export const universeRenderer = defineRendererExtension({
  kind: 'feature',
  manifest,
  shared: universeShared,
  activate(ctx) {
    ctx.tabKinds.register({
      id: 'universe',
      title: 'Universe',
      component: UniverseTab,
      icon: () =>
        createElement(Orbit, { width: 14, height: 14, style: { color: 'var(--color-accent)' } }),
      singleton: true,
      pinned: true
    });
    ctx.launcherApps.register(createUniverseApp(() => ctx.tabs.open('universe', {})));
  }
});
