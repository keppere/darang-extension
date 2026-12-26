import {
  getCloudSyncState,
  getHostDocumentTab,
  openHostCloudDocumentTab,
  type HostDocumentTab
} from '@host/renderer/cloudDocuments';
import { closeTabs, focusTab, listTabs, openTab, renameTab } from '@host/renderer/tabs';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { ancestorIds, findRequest, renameItem } from '@ext/http/shared/collectionEdits';
import { MOCK_TAB } from '../mock/mockTabs';
import { RUN_TAB } from '../run/runTabs';
import { editCollection, getOpenCollection, useCollectionsStore } from './collections.store';
import { selectItem, setExpanded } from './collectionViews.store';

export const REQUEST_TAB = 'http-request';

/** A request in a tab of its own. The request itself is in its collection. */
export interface RequestTabPayload {
  collectionId: string;
  requestId: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'http-collection': { docId: string };
    'http-request': RequestTabPayload;
  }
}

/** The collection a tab shows, shows a request of, runs or serves. */
export function tabCollectionId({
  extension
}: Pick<HostDocumentTab, 'extension'>): string | undefined {
  if (extension?.kind === COLLECTION_TYPE) return extension.payload.docId;
  if (
    extension?.kind === REQUEST_TAB ||
    extension?.kind === RUN_TAB ||
    extension?.kind === MOCK_TAB
  ) {
    return extension.payload.collectionId;
  }
  return undefined;
}

export function openTabCollectionId(tabId: string): string | undefined {
  const tab = getHostDocumentTab(tabId);
  return tab && tabCollectionId(tab);
}

export function openRequestTab(collectionId: string, requestId: string): void {
  const open = listTabs(REQUEST_TAB).find(
    ({ payload }) => payload.collectionId === collectionId && payload.requestId === requestId
  );
  if (open) {
    focusTab(open.tabId);
    return;
  }
  const entry = getOpenCollection(collectionId);
  const request = entry && findRequest(entry.collection, requestId);
  if (request) openTab(REQUEST_TAB, { collectionId, requestId }, { title: request.name });
}

/** Opens the collection's tab at one of its requests. */
export function showInCollection(collectionId: string, requestId: string): void {
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  if (!document) return;
  const entry = getOpenCollection(collectionId);
  if (entry) setExpanded(collectionId, ancestorIds(entry.collection, requestId), true);
  selectItem(collectionId, requestId, { isRequest: true });
  openHostCloudDocumentTab(collectionId, document.name, COLLECTION_TYPE, document.content ?? '');
}

/** Closes the tabs of a collection's requests: all of them, or those that show one of `requestIds`. */
export function closeRequestTabs(collectionId: string, requestIds?: ReadonlySet<string>): void {
  const ids = listTabs(REQUEST_TAB)
    .filter(
      ({ payload }) =>
        payload.collectionId === collectionId && (requestIds?.has(payload.requestId) ?? true)
    )
    .map(({ tabId }) => tabId);
  if (ids.length > 0) void closeTabs(ids);
}

/** A request's tab was renamed where tabs are listed: that renames the request. */
export function renameTabRequest(
  { collectionId, requestId }: RequestTabPayload,
  name: string
): void {
  editCollection(collectionId, collection => renameItem(collection, requestId, name));
}

/** Gives every request tab its request's name. */
export function syncRequestTabTitles(): void {
  const { open } = useCollectionsStore.getState();
  for (const { tabId, payload } of listTabs(REQUEST_TAB)) {
    const entry = open[payload.collectionId];
    const name = entry && findRequest(entry.collection, payload.requestId)?.name;
    if (name !== undefined && getHostDocumentTab(tabId)?.title !== name) renameTab(tabId, name);
  }
}
