import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { closeTabs, focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { findItem } from '@ext/http/shared/collectionEdits';
import { getOpenCollection } from '../collections/collections.store';

export const RUN_TAB = 'http-run';

/** A run of a folder, or of the whole collection. */
export interface RunTabPayload {
  collectionId: string;
  folderId?: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'http-run': RunTabPayload;
  }
}

function nameOf({ collectionId, folderId }: RunTabPayload): string {
  const entry = getOpenCollection(collectionId);
  const folder = entry && folderId !== undefined && findItem(entry.collection, folderId);
  if (folder) return folder.name;
  // It can be run from a list, before a tab has loaded it.
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  return entry?.name ?? document?.name ?? 'collection';
}

export function openRunTab(collectionId: string, folderId?: string): void {
  const open = listTabs(RUN_TAB).find(
    ({ payload }) => payload.collectionId === collectionId && payload.folderId === folderId
  );
  if (open) {
    focusTab(open.tabId);
    return;
  }
  const payload = { collectionId, folderId };
  openTab(RUN_TAB, payload, { title: `Run of ${nameOf(payload)}` });
}

/** For a collection that was deleted. */
export function closeRunTabs(collectionId: string): void {
  const ids = listTabs(RUN_TAB)
    .filter(({ payload }) => payload.collectionId === collectionId)
    .map(({ tabId }) => tabId);
  if (ids.length > 0) void closeTabs(ids);
}
