import { lazy } from 'react';
import type { OpenTableTarget } from '@host/renderer/dialects';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';

export interface MongoDocumentsTabPayload {
  readonly connectionId: string;
  readonly database: string;
  readonly collection: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-documents': MongoDocumentsTabPayload;
  }
}

export const MONGO_DOCUMENTS_TAB_KIND = 'mongo-documents' as const;

/** Opens a collection's or view's Documents tab, or focuses the one already on it. */
export function openMongoDocumentsTab({
  connectionId,
  database,
  table: collection
}: OpenTableTarget): string {
  const existing = listTabs(MONGO_DOCUMENTS_TAB_KIND).find(
    ({ payload }) =>
      payload.connectionId === connectionId &&
      payload.database === database &&
      payload.collection === collection
  );
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  return openTab(
    MONGO_DOCUMENTS_TAB_KIND,
    { connectionId, database, collection },
    { title: collection, connectionId, database }
  );
}

export const LazyMongoDocumentsTab = lazy(() =>
  import('./MongoDocumentsTab').then(module => ({ default: module.MongoDocumentsTab }))
);
