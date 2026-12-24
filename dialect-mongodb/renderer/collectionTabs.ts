// ──────────────────────────────────────────────
// collectionTabs.ts: the Schema, Indexes, Pipeline and Changes tabs of a collection, and what every tab on a collection,
// Documents and Explain included, does when it is renamed or dropped.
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
import {
  explainTabTitle,
  MONGO_EXPLAIN_TAB_KIND,
  type MongoExplainTabPayload
} from './explain/explainTabKind';
import { MONGO_PIPELINE_TAB_KIND } from './pipeline/pipelineTab';

export interface MongoCollectionRef {
  readonly connectionId: string;
  readonly database: string;
  readonly collection: string;
}

/** Without a collection it watches the whole database. */
export type MongoChangesTabPayload = Omit<MongoCollectionRef, 'collection'> & {
  readonly collection?: string;
};

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-schema': MongoCollectionRef;
    'mongo-indexes': MongoCollectionRef;
    'mongo-changes': MongoChangesTabPayload;
  }
}

export const MONGO_SCHEMA_TAB_KIND = 'mongo-schema' as const;
export const MONGO_INDEXES_TAB_KIND = 'mongo-indexes' as const;
export const MONGO_CHANGES_TAB_KIND = 'mongo-changes' as const;

type TitledTabKind =
  | typeof MONGO_SCHEMA_TAB_KIND
  | typeof MONGO_INDEXES_TAB_KIND
  | typeof MONGO_PIPELINE_TAB_KIND
  | typeof MONGO_CHANGES_TAB_KIND;

const COLLECTION_TAB_KINDS = [
  MONGO_DOCUMENTS_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND,
  MONGO_INDEXES_TAB_KIND,
  MONGO_PIPELINE_TAB_KIND,
  MONGO_CHANGES_TAB_KIND,
  MONGO_EXPLAIN_TAB_KIND
] as const;

const TITLES: Readonly<Record<TitledTabKind, (name: string) => string>> = {
  'mongo-schema': collection => `Schema: ${collection}`,
  'mongo-indexes': collection => `Indexes: ${collection}`,
  'mongo-pipeline': collection => `Pipeline: ${collection}`,
  'mongo-changes': name => `Changes: ${name}`
};

const isSame = (
  a: Pick<MongoExplainTabPayload, 'connectionId' | 'database'> & { readonly collection?: string },
  b: MongoChangesTabPayload
) =>
  a.connectionId === b.connectionId && a.database === b.database && a.collection === b.collection;

/** Opens the tab, or focuses the one already on this collection. */
export function openCollectionTab(
  kind: Exclude<TitledTabKind, typeof MONGO_CHANGES_TAB_KIND>,
  ref: MongoCollectionRef
): string {
  const existing = listTabs(kind).find(({ payload }) => isSame(payload, ref));
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const { connectionId, database, collection } = ref;
  return openTab(kind, ref, { title: TITLES[kind](collection), connectionId, database });
}

export function openChangesTab(ref: MongoChangesTabPayload): string {
  const existing = listTabs(MONGO_CHANGES_TAB_KIND).find(({ payload }) => isSame(payload, ref));
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const { connectionId, database, collection } = ref;
  const title = TITLES[MONGO_CHANGES_TAB_KIND](collection ?? database);
  return openTab(MONGO_CHANGES_TAB_KIND, ref, { title, connectionId, database });
}

export function followCollectionRename(ref: MongoCollectionRef, newName: string): void {
  for (const kind of COLLECTION_TAB_KINDS) {
    for (const { tabId, payload } of listTabs(kind)) {
      if (!isSame(payload, ref)) continue;
      if (kind === MONGO_EXPLAIN_TAB_KIND) {
        updateTabPayload(tabId, kind, previous => ({
          ...previous,
          collection: newName,
          query: { ...previous.query, collection: newName }
        }));
      } else {
        updateTabPayload(tabId, kind, previous => ({ ...previous, collection: newName }));
      }
      renameTab(tabId, titleOf(kind, newName));
    }
  }
}

function titleOf(kind: (typeof COLLECTION_TAB_KINDS)[number], collection: string): string {
  if (kind === MONGO_DOCUMENTS_TAB_KIND) return collection;
  return kind === MONGO_EXPLAIN_TAB_KIND ? explainTabTitle(collection) : TITLES[kind](collection);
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
export const LazyMongoChangesTab = lazy(() =>
  import('./changes/MongoChangesTab').then(module => ({ default: module.MongoChangesTab }))
);
