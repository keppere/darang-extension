import {
  createCloudDocumentRecord,
  getCloudSyncState,
  getHostCloudDocuments,
  getScopedCloudDocuments,
  loadCloudDocuments,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import type { CloudDocument } from '@shared/types/document.types';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  COLLECTION_TYPE,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { DEFAULT_COLLECTION_NAME, emptyDefaultCollection } from '@ext/http/shared/singleRequests';
import {
  getOpenCollection,
  isSameVersion,
  type StoredVersion
} from '../collections/collections.store';

/** Read before the whole text is parsed: Home asks this of every collection. */
const MARK = /"isDefault"\s*:\s*true/;

const known = new Map<string, { version: StoredVersion; collection?: HttpCollection }>();

/** What a document holds if it is a default collection. Each version of it is read once. */
export function readDefaultCollection(document: CloudDocument): HttpCollection | undefined {
  const { id, type, content, updatedAt } = document;
  if (type !== COLLECTION_TYPE || !content) return undefined;
  const before = known.get(id);
  if (before && isSameVersion(before.version, document)) return before.collection;
  const parsed = MARK.test(content) ? parseCollection(content) : undefined;
  const collection =
    parsed?.ok && parsed.collection.isDefault === true ? parsed.collection : undefined;
  known.set(id, { version: { updatedAt, content }, collection });
  return collection;
}

/** Usually one. Devices that each made theirs before they synced have more: the first is the one new requests go to. */
export const defaultCollectionsOf = (documents: readonly CloudDocument[]): CloudDocument[] =>
  documents
    .filter(document => readDefaultCollection(document) !== undefined)
    .sort((a, b) => (a.id < b.id ? -1 : 1));

export function isDefaultCollection(collectionId: string): boolean {
  const open = getOpenCollection(collectionId);
  if (open) return open.collection.isDefault === true;
  const document = getHostCloudDocuments().find(({ id }) => id === collectionId);
  return document !== undefined && readDefaultCollection(document) !== undefined;
}

/** The name of a collection where it stands alone. A second default collection is numbered. */
export function collectionTitle(
  { id, name }: Pick<CloudDocument, 'id' | 'name'>,
  documents: readonly CloudDocument[]
): string {
  const index = defaultCollectionsOf(documents).findIndex(other => other.id === id);
  if (index < 0) return name;
  return index === 0 ? DEFAULT_COLLECTION_NAME : `${DEFAULT_COLLECTION_NAME} ${index + 1}`;
}

async function findOrMake(): Promise<string> {
  // Without the list, a second one would be made beside the one that is there.
  if (!getCloudSyncState().hasLoaded) await loadCloudDocuments();
  const { hasLoaded, error } = getCloudSyncState();
  if (!hasLoaded) throw new Error(error ?? 'Your documents could not be loaded.');
  const [first] = defaultCollectionsOf(getScopedCloudDocuments());
  if (first) return first.id;
  const document = await createCloudDocumentRecord({
    name: DEFAULT_COLLECTION_NAME,
    type: COLLECTION_TYPE,
    content: serializeCollection(emptyDefaultCollection())
  });
  upsertCloudDocument(document);
  return document.id;
}

let pending: Promise<string> | undefined;

/** The collection for requests that are made in none, made with the first of them. */
export function ensureDefaultCollection(): Promise<string> {
  pending ??= findOrMake().finally(() => {
    pending = undefined;
  });
  return pending;
}
