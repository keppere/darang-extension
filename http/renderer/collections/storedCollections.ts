import {
  getHostCloudDocuments,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  COLLECTION_TYPE,
  emptyCollection,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { enqueueWrite, flushCollection } from './collectionAutosave';
import { editCollection, getOpenCollection } from './collections.store';

function readStored(collectionId: string) {
  const document = getHostCloudDocuments().find(
    ({ id, type }) => id === collectionId && type === COLLECTION_TYPE
  );
  if (!document) return undefined;
  const text = document.content ?? '';
  const parsed = parseCollection(text);
  // An empty text is a document nothing was ever saved to.
  const collection = parsed.ok ? parsed.collection : text === '' ? emptyCollection() : undefined;
  return collection && { text, collection };
}

/** The collection as it is on screen or, when no tab shows it, as it is stored. */
export const readCollection = (collectionId: string): HttpCollection | undefined =>
  getOpenCollection(collectionId)?.collection ?? readStored(collectionId)?.collection;

async function changeStored(
  collectionId: string,
  edit: (collection: HttpCollection) => HttpCollection
): Promise<void> {
  const stored = readStored(collectionId);
  if (!stored) throw new Error('The collection it was meant for cannot be read.');
  const changed = edit(stored.collection);
  if (changed === stored.collection) return;
  const document = await updateCloudDocumentRecord({
    id: collectionId,
    content: serializeCollection(changed),
    baseContent: stored.text
  });
  upsertCloudDocument(document);
}

/** Edits a collection whether a tab shows it or not. Resolves once it is stored. */
export async function changeCollection(
  collectionId: string,
  edit: (collection: HttpCollection) => HttpCollection
): Promise<void> {
  while (!getOpenCollection(collectionId)) {
    let isStored = false;
    await enqueueWrite(collectionId, async () => {
      // A tab can have opened it while another write was running.
      if (getOpenCollection(collectionId)) return;
      await changeStored(collectionId, edit);
      isStored = true;
    });
    if (isStored) return;
  }
  editCollection(collectionId, edit);
  await flushCollection(collectionId);
}
