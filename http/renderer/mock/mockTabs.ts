import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { closeTabs, focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { getOpenCollection } from '../collections/collections.store';

export const MOCK_TAB = 'http-mock';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'http-mock': { collectionId: string };
  }
}

const tabIdsOf = (collectionId: string): string[] =>
  listTabs(MOCK_TAB)
    .filter(({ payload }) => payload.collectionId === collectionId)
    .map(({ tabId }) => tabId);

/** Opens the mock server of a collection. It does not start it. */
export function openMockTab(collectionId: string): void {
  const [open] = tabIdsOf(collectionId);
  if (open !== undefined) {
    focusTab(open);
    return;
  }
  // It can be opened from a list, before a tab has loaded the collection.
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  const name = getOpenCollection(collectionId)?.name ?? document?.name ?? 'collection';
  openTab(MOCK_TAB, { collectionId }, { title: `Mock Server of ${name}` });
}

/** For a collection that was deleted. */
export function closeMockTabs(collectionId: string): void {
  const ids = tabIdsOf(collectionId);
  if (ids.length > 0) void closeTabs(ids);
}
