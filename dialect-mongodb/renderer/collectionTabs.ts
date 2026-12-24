// ──────────────────────────────────────────────
// collectionTabs.ts: the Schema, Indexes and Pipeline tabs of a collection, and what every tab on a collection does when it is
// renamed or dropped.
// ──────────────────────────────────────────────

import { lazy } from 'react';
import {
  dropTabs,
  focusTab,
  listTabs,
  openTab,
  renameTab,
  updateTabPayload
} from '@host/renderer/tabs';
import { MONGO_DOCUMENTS_TAB_KIND } from './documents/mongoDocumentsTabKind';
import { MONGO_PIPELINE_TAB_KIND } from './pipeline/pipelineTab';

export interface MongoCollectionRef {
  readonly connectionId: string;
  readonly database: string;
  readonly collection: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-schema': MongoCollectionRef;
    'mongo-indexes': MongoCollectionRef;
  }
}

export const MONGO_SCHEMA_TAB_KIND = 'mongo-schema' as const;
export const MONGO_INDEXES_TAB_KIND = 'mongo-indexes' as const;

type CollectionTabKind =
  typeof MONGO_SCHEMA_TAB_KIND | typeof MONGO_INDEXES_TAB_KIND | typeof MONGO_PIPELINE_TAB_KIND;

const COLLECTION_TAB_KINDS = [
  MONGO_DOCUMENTS_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND,
  MONGO_INDEXES_TAB_KIND,
  MONGO_PIPELINE_TAB_KIND
] as const;

const TITLES: Readonly<Record<CollectionTabKind, (collection: string) => string>> = {
  'mongo-schema': collection => `Schema: ${collection}`,
  'mongo-indexes': collection => `Indexes: ${collection}`,
  'mongo-pipeline': collection => `Pipeline: ${collection}`
};

const isSame = (a: MongoCollectionRef, b: MongoCollectionRef) =>
  a.connectionId === b.connectionId && a.database === b.database && a.collection === b.collection;

/** Opens the tab, or focuses the one already on this collection. */
export function openCollectionTab(kind: CollectionTabKind, ref: MongoCollectionRef): string {
  const existing = listTabs(kind).find(({ payload }) => isSame(payload, ref));
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const { connectionId, database, collection } = ref;
  return openTab(kind, ref, { title: TITLES[kind](collection), connectionId, database });
}

export function followCollectionRename(ref: MongoCollectionRef, newName: string): void {
  for (const kind of COLLECTION_TAB_KINDS) {
    for (const { tabId, payload } of listTabs(kind)) {
      if (!isSame(payload, ref)) continue;
      updateTabPayload(tabId, kind, previous => ({ ...previous, collection: newName }));
      renameTab(tabId, kind === MONGO_DOCUMENTS_TAB_KIND ? newName : TITLES[kind](newName));
    }
  }
}

export function closeCollectionTabs(ref: MongoCollectionRef): void {
  dropTabs(
    COLLECTION_TAB_KINDS.flatMap(kind =>
      listTabs(kind).flatMap(({ tabId, payload }) => (isSame(payload, ref) ? tabId : []))
    )
  );
}

export const LazyMongoSchemaTab = lazy(() =>
  import('./schema/MongoSchemaTab').then(module => ({ default: module.MongoSchemaTab }))
);
export const LazyMongoIndexesTab = lazy(() =>
  import('./indexes/MongoIndexesTab').then(module => ({ default: module.MongoIndexesTab }))
);
