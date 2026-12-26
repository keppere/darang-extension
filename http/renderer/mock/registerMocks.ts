import { createElement, lazy } from 'react';
import { Server } from 'lucide-react';
import type { RendererContext } from '@host/renderer/lifecycle';
import { MockSync } from './MockSync';
import { MOCK_TAB } from './mockTabs';
import { collectionSectionKey } from '../sidebar/collectionSection';

const LazyMockTab = lazy(() => import('./MockTab').then(({ MockTab }) => ({ default: MockTab })));

/** The tab a collection is served from. A tab that is opened again after a restart starts nothing. */
export function registerMocks(ctx: RendererContext): void {
  ctx.tabKinds.register({
    id: MOCK_TAB,
    title: 'Mock Server',
    component: LazyMockTab,
    icon: () => createElement(Server, { size: 14 }),
    persisted: true,
    sectionKey: ({ collectionId }) => collectionSectionKey(collectionId)
  });
  ctx.appEffects.register(MockSync);
}
