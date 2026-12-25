import { focusTab, listTabs, openTab } from '@host/renderer/tabs';

export const HISTORY_TAB = 'http-history';

/** Of one collection, or everything. */
export interface HistoryTabPayload {
  collectionId?: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'http-history': HistoryTabPayload;
  }
}

export function openHistoryTab(collection?: { id: string; name: string }): void {
  const open = listTabs(HISTORY_TAB).find(({ payload }) => payload.collectionId === collection?.id);
  if (open) {
    focusTab(open.tabId);
    return;
  }
  openTab(
    HISTORY_TAB,
    { collectionId: collection?.id },
    { title: collection ? `History of ${collection.name}` : 'HTTP history' }
  );
}
