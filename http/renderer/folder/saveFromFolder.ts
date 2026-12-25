import {
  getCloudSyncState,
  getHostTabs,
  renameHostTab,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { parseCollection } from '@ext/http/shared/collectionDocument';
import { flushCollection } from '../collections/collectionAutosave';
import { editCollection, getOpenCollection } from '../collections/collections.store';

export interface CollectionText {
  name: string;
  content: string;
}

/** What the changes on screen were made from. */
export interface ReplacedCollection extends CollectionText {
  collectionId: string;
  /** The copy the tabs showed, if any did. */
  shown?: HttpCollection;
}

async function rename(collectionId: string, name: string): Promise<void> {
  const stored = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  const content = stored?.content ?? '';
  const document = await updateCloudDocumentRecord({
    id: collectionId,
    name,
    content,
    baseContent: content
  });
  upsertCloudDocument(document);
  for (const tab of getHostTabs()) {
    if (tab.cloudDocumentId === collectionId) renameHostTab(tab.id, name);
  }
}

/** Saves what a read ends in. An edit made since the changes were shown is never overwritten. */
export async function replaceCollection(
  replaced: ReplacedCollection,
  { name, content }: CollectionText
): Promise<void> {
  const { collectionId, shown } = replaced;
  const open = getOpenCollection(collectionId);
  if (open?.collection !== shown || (open && open.name !== replaced.name)) {
    throw new Error('The collection has changed meanwhile. Look at the changes again.');
  }
  if (open) {
    const parsed = parseCollection(content);
    if (!parsed.ok) throw new Error('What the folder holds cannot be read as a collection.');
    editCollection(collectionId, () => parsed.collection);
    await flushCollection(collectionId);
  } else {
    // Merged with what another device saved in between. A collection nothing was saved to yet is stored as an empty text.
    const stored = getCloudSyncState().documents.find(({ id }) => id === collectionId)?.content;
    const baseContent = stored ? replaced.content : '';
    upsertCloudDocument(
      await updateCloudDocumentRecord({ id: collectionId, content, baseContent })
    );
  }
  if (name !== replaced.name) await rename(collectionId, name);
}
