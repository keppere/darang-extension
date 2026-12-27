// ──────────────────────────────────────────────
// schemaActions.ts: what a field of the Schema tab opens in the other tabs of its collection.
// ──────────────────────────────────────────────

import { shellKey } from '@ext/dialect-mongodb/shared/mongoShellText';
import {
  MONGO_INDEXES_TAB_KIND,
  openCollectionTab,
  type MongoCollectionRef
} from '../collectionTabs';
import { askForFilter } from '../documents/askedFilters.store';
import { openMongoDocumentsTab } from '../documents/mongoDocumentsTabKind';
import { changeIndexes } from '../indexes/indexChanges.store';

/** Shows the documents that have the field, with a filter to go on from. */
export function filterDocumentsBy(
  { connectionId, database, collection }: MongoCollectionRef,
  path: string
): void {
  const tabId = openMongoDocumentsTab({ connectionId, database, table: collection });
  askForFilter(tabId, `{ ${shellKey(path)}: { $exists: true } }`);
}

export function createIndexOn(target: MongoCollectionRef, path: string): void {
  const tabId = openCollectionTab(MONGO_INDEXES_TAB_KIND, target);
  changeIndexes(tabId, { type: 'add', start: { keys: [{ field: path, kind: 'asc' }] } });
}
