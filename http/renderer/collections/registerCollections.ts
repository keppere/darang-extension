import { createElement, lazy } from 'react';
import { ArrowRight, History, ListTree } from 'lucide-react';
import type { AppEffectProps } from '@host/renderer/appEffects';
import type { RendererContext } from '@host/renderer/lifecycle';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import { httpShared } from '@ext/http/shared';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { flushTab, hasTabSaveError } from './collectionAutosave';
import { forgetCollection, isScratch, useCollectionsStore } from './collections.store';
import { openTabCollectionId, renameTabRequest, REQUEST_TAB } from './collectionTabs';
import { dropCollectionView } from './collectionViews.store';
import { folderFileActions } from '../folder/folderMenu';
import { HISTORY_TAB } from '../history/openHistoryTab';
import { CollectionIcon } from '../icons';
import { openMockTab } from '../mock/mockTabs';
import { openRunTab } from '../run/runTabs';
import { collectionSectionKey } from '../sidebar/collectionSection';
import { collectionSidebarSection } from '../sidebar/collectionSidebarSection';
import { hideRequest } from '../sidebar/sidebarTree';
import { openExport } from '../transfer/export.store';
import { useCollectionSync } from './useCollectionSync';
import { apiClientHome } from '../home/apiClientHome';
import { isDefaultCollection } from '../single/defaultCollection';
import { dropIfNeverFilled } from '../single/newRequest';

const log = rootLog.child('http-collections');

const LazyRequestsTab = lazy(() =>
  import('./RequestsTab').then(({ RequestsTab }) => ({ default: RequestsTab }))
);
const LazyRequestTab = lazy(() =>
  import('../request/RequestTab').then(({ RequestTab }) => ({ default: RequestTab }))
);
const LazyHistoryTab = lazy(() =>
  import('../history/HistoryTab').then(({ HistoryTab }) => ({ default: HistoryTab }))
);

function CollectionSync({ authInitialized }: AppEffectProps) {
  useCollectionSync(authInitialized);
  return null;
}

/** The collection document: its kind, its tabs, and what keeps the open ones loaded and saved. */
export function registerCollections(ctx: RendererContext): void {
  ctx.shared.register(httpShared);

  ctx.tabKinds.register({
    id: COLLECTION_TYPE,
    title: 'Untitled Collection',
    component: LazyRequestsTab,
    icon: () => createElement(ListTree, { size: 14 }),
    persisted: true,
    sticky: true,
    sectionKey: ({ docId }) => collectionSectionKey(docId)
  });
  ctx.tabKinds.register({
    id: REQUEST_TAB,
    title: 'Request',
    component: LazyRequestTab,
    icon: () => createElement(ArrowRight, { size: 14 }),
    persisted: true,
    sectionKey: ({ collectionId }) =>
      isScratch(collectionId) ? undefined : collectionSectionKey(collectionId),
    onRenamed: renameTabRequest,
    onClosed: payload => {
      hideRequest(payload.collectionId, payload.requestId);
      dropIfNeverFilled(payload).catch(err => {
        log.warn('A request that was never filled in could not be removed', {
          reason: errorMessage(err)
        });
      });
    }
  });

  ctx.tabKinds.register({
    id: HISTORY_TAB,
    title: 'API history',
    component: LazyHistoryTab,
    icon: () => createElement(History, { size: 14 }),
    persisted: true,
    sectionKey: ({ collectionId }) =>
      collectionId === undefined ? undefined : collectionSectionKey(collectionId)
  });

  ctx.documentKinds.register({
    id: COLLECTION_TYPE,
    tabKind: COLLECTION_TYPE,
    createTabPayload: docId => ({ docId }),
    docIdFromPayload: ({ docId }) => docId,
    icon: props => createElement(CollectionIcon, { size: Number(props?.width ?? 14) }),
    home: apiClientHome,
    autosaves: true,
    supportsManualSave: false,
    fileMenuActions: docId => [
      { label: 'Run…', onClick: () => openRunTab(docId) },
      { label: 'Mock Server', onClick: () => openMockTab(docId) },
      ...(isDefaultCollection(docId)
        ? []
        : [
            { label: 'Export Collection…', onClick: () => openExport(docId) },
            ...folderFileActions(docId)
          ])
    ],
    save: flushTab,
    saveFailed: hasTabSaveError,
    subscribeSaveFailed: listener => useCollectionsStore.subscribe(listener),
    onDeleted(tabId) {
      const collectionId = openTabCollectionId(tabId);
      if (collectionId === undefined) return;
      // Before the tab closes: closing would save what is unsaved.
      forgetCollection(collectionId);
      dropCollectionView(collectionId);
    }
  });

  ctx.sidebarSections.register(collectionSidebarSection);
  ctx.appEffects.register(CollectionSync);
}
