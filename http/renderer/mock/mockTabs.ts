import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { getOpenCollection } from '../collections/collections.store';

export const MOCK_TAB = 'http-mock';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'http-mock': { collectionId: string };
  }
}

/** Opens the mock server of a collection. It does not start it. */
export function openMockTab(collectionId: string): void {
  const open = listTabs(MOCK_TAB).find(({ payload }) => payload.collectionId === collectionId);
  if (open) {
    focusTab(open.tabId);
    return;
  }
  // It can be opened from a list, before a tab has loaded the collection.
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  const name = getOpenCollection(collectionId)?.name ?? document?.name ?? 'collection';
  openTab(MOCK_TAB, { collectionId }, { title: `Mock Server of ${name}` });
}
