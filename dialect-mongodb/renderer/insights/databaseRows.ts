// ──────────────────────────────────────────────
// databaseRows.ts: the collections and the indexes of a database as rows: the largest and the least used first.
// ──────────────────────────────────────────────

import { formatBytesKB } from '@host/renderer/platform';
import {
  isUnusedIndex,
  type CollectionSize,
  type IndexUse,
  type MongoDatabaseInsights
} from '@ext/dialect-mongodb/shared/insightsOps';
import type { MongoColumn } from '../table/mongoTableRows';
import { countText, timeText } from '../topology/topologyParts';

export type CollectionRow = { readonly kind: 'collection' } & CollectionSize;
export type IndexRow = { readonly kind: 'index'; readonly bytes?: number } & IndexUse;
export type DatabaseRow = CollectionRow | IndexRow;

export const databaseRowId = (row: DatabaseRow) =>
  row.kind === 'collection' ? `c/${row.collection}` : `i/${row.collection}\n${row.name}`;

export function databaseRows({ collections, indexes }: MongoDatabaseInsights): {
  readonly collections: readonly CollectionRow[];
  readonly indexes: readonly IndexRow[];
} {
  const sizes = collections.kind === 'read' ? collections.value.items : [];
  const uses = indexes.kind === 'read' ? indexes.value : [];
  const bytesOf = new Map(sizes.map(({ collection, indexSizes }) => [collection, indexSizes]));
  return {
    collections: sizes
      .map((size): CollectionRow => ({ kind: 'collection', ...size }))
      .sort((a, b) => b.storageBytes + b.indexBytes - a.storageBytes - a.indexBytes),
    indexes: uses
      .map((use): IndexRow => ({
        kind: 'index',
        ...use,
        bytes: bytesOf.get(use.collection)?.[use.name]
      }))
      .sort(
        (a, b) =>
          Number(isUnusedIndex(b)) - Number(isUnusedIndex(a)) ||
          a.operations - b.operations ||
          a.collection.localeCompare(b.collection)
      )
  };
}

const NEVER = 'Never';
const BEING_BUILT = 'Being built';

export function usedText(use: IndexUse): string {
  if (use.isBuilding) return BEING_BUILT;
  return isUnusedIndex(use) ? NEVER : `${countText(use.operations)} times`;
}

export const traitsText = ({ isUnique, isTtl }: IndexUse) =>
  [isUnique && 'unique', isTtl && 'TTL'].filter(Boolean).join(', ') || undefined;

const bytesColumn = (
  name: string,
  field: 'dataBytes' | 'storageBytes' | 'indexBytes'
): MongoColumn<CollectionRow> => ({
  name,
  isNumber: true,
  text: row => formatBytesKB(row[field]),
  sortBy: row => row[field]
});

export const COLLECTION_COLUMNS: readonly MongoColumn<CollectionRow>[] = [
  { name: 'Collection', text: ({ collection }) => collection },
  {
    name: 'Documents',
    isNumber: true,
    text: ({ documents }) => (documents === undefined ? undefined : countText(documents)),
    sortBy: ({ documents }) => documents
  },
  bytesColumn('Data', 'dataBytes'),
  bytesColumn('On disk', 'storageBytes'),
  bytesColumn('Indexes on disk', 'indexBytes')
];

export const INDEX_COLUMNS: readonly MongoColumn<IndexRow>[] = [
  { name: 'Index', text: ({ name }) => name },
  { name: 'Keys', text: ({ key }) => key },
  { name: 'Collection', text: ({ collection }) => collection },
  {
    name: 'Used',
    text: usedText,
    sortBy: ({ operations }) => operations,
    tone: text => (text === NEVER ? 'warning' : 'neutral')
  },
  {
    name: 'Counted since',
    text: ({ sinceMs }) => (sinceMs === undefined ? undefined : timeText(sinceMs)),
    sortBy: ({ sinceMs }) => sinceMs
  },
  {
    name: 'On disk',
    isNumber: true,
    text: ({ bytes }) => (bytes === undefined ? undefined : formatBytesKB(bytes)),
    sortBy: ({ bytes }) => bytes
  },
  { name: 'Kind', text: traitsText },
  { name: 'Counted by', text: ({ hosts }) => hosts.join(', ') || undefined }
];
