import { createElement, lazy } from 'react';
import { FileText, FolderTree } from 'lucide-react';
import type { AppEffectProps } from '@host/renderer/appEffects';
import type { RendererContext } from '@host/renderer/lifecycle';
import { httpShared } from '@ext/http/shared';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { flushTab, hasTabSaveError, markDeletedHere } from './collectionAutosave';
import { forgetCollection, useCollectionsStore } from './collections.store';
import { openTabCollectionId, renameTabRequest, REQUEST_TAB } from './collectionTabs';
import { dropCollectionView } from './collectionViews.store';
import { useCollectionSync } from './useCollectionSync';

const LazyCollectionTab = lazy(() =>
  import('./CollectionTab').then(({ CollectionTab }) => ({ default: CollectionTab }))
);
const LazyRequestTab = lazy(() =>
  import('../request/RequestTab').then(({ RequestTab }) => ({ default: RequestTab }))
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
    component: LazyCollectionTab,
    icon: () => createElement(FolderTree, { size: 14 }),
    persisted: true
  });
  ctx.tabKinds.register({
    id: REQUEST_TAB,
    title: 'Request',
    component: LazyRequestTab,
    icon: () => createElement(FileText, { size: 14 }),
    persisted: true,
    onRenamed: renameTabRequest
  });

  ctx.documentKinds.register({
    id: COLLECTION_TYPE,
    tabKind: COLLECTION_TYPE,
    createTabPayload: docId => ({ docId }),
    docIdFromPayload: ({ docId }) => docId,
    icon: props =>
      createElement(FolderTree, {
        className: props?.className,
        width: props?.width ?? 13,
        height: props?.height ?? 13
      }),
    autosaves: true,
    supportsManualSave: false,
    save: flushTab,
    saveFailed: hasTabSaveError,
    subscribeSaveFailed: listener => useCollectionsStore.subscribe(listener),
    onCloudDocumentDeleting({ id, type }) {
      if (type === COLLECTION_TYPE) markDeletedHere(id);
    },
    onDeleted(tabId) {
      const collectionId = openTabCollectionId(tabId);
      if (collectionId === undefined) return;
      // Before the tab closes: closing would save what is unsaved.
      forgetCollection(collectionId);
      dropCollectionView(collectionId);
    }
  });

  ctx.appEffects.register(CollectionSync);
}
