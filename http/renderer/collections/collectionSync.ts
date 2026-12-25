import {
  getCloudSyncState,
  getHostTabs,
  isCloudDocumentBeingDeleted,
  isHostSyncOrAuthBusy
} from '@host/renderer/cloudDocuments';
import type { CloudDocument } from '@shared/types/document.types';
import {
  emptyCollection,
  parseCollection,
  type ParsedCollection
} from '@ext/http/shared/collectionDocument';
import { isDeletedHere, scheduleSave, unmarkDeletedHere } from './collectionAutosave';
import {
  forgetCollection,
  getOpenCollection,
  hasUnsavedEdits,
  patchCollection,
  showCollection,
  useCollectionsStore
} from './collections.store';
import { closeRequestTabs, syncRequestTabTitles, tabCollectionId } from './collectionTabs';
import { dropCollectionView, getCollectionView } from './collectionViews.store';

const READ_PROBLEMS: Record<Extract<ParsedCollection, { ok: false }>['reason'], string> = {
  'not-json': 'The saved copy of this collection is damaged. It was left as it is.',
  'not-a-collection': 'This document does not hold a collection. It was left as it is.',
  'newer-version': 'It was saved by a later version of Darang. Update Darang to open it.'
};

/** Shows a stored document. One that cannot be read becomes a problem, never an empty collection saved over it. */
function load(collectionId: string, document: CloudDocument, replacedAt: readonly string[]): void {
  if (document.content === null || document.content === undefined) {
    forgetCollection(collectionId, 'The saved copy of this collection has no content.');
    return;
  }
  // An empty text is a document nothing was ever saved to.
  const parsed: ParsedCollection =
    document.content === ''
      ? { ok: true, collection: emptyCollection(), isRepaired: false }
      : parseCollection(document.content);
  if (!parsed.ok) {
    forgetCollection(collectionId, READ_PROBLEMS[parsed.reason]);
    return;
  }
  getCollectionView(collectionId);
  showCollection(collectionId, {
    name: document.name,
    collection: parsed.collection,
    saved: parsed.collection,
    baseText: document.content,
    updatedAt: document.updatedAt,
    replacedAt
  });
}

function follow(collectionId: string, document: CloudDocument): void {
  const entry = getOpenCollection(collectionId);
  if (!entry) {
    load(collectionId, document, []);
    return;
  }
  if (entry.replacedAt.includes(document.updatedAt)) return;
  if (document.content === entry.baseText) {
    const { name, updatedAt } = document;
    if (name !== entry.name || updatedAt !== entry.updatedAt) {
      patchCollection(collectionId, { name, updatedAt });
    }
    return;
  }
  // Unsaved edits stay on screen. Their save is merged with what is stored now, and brings the result back.
  if (hasUnsavedEdits(entry)) scheduleSave(collectionId);
  else load(collectionId, document, entry.replacedAt);
}

function followMissing(collectionId: string): void {
  if (isDeletedHere(collectionId)) {
    forgetCollection(collectionId);
    dropCollectionView(collectionId);
    closeRequestTabs(collectionId);
    return;
  }
  const { hasLoaded, error } = getCloudSyncState();
  const entry = getOpenCollection(collectionId);
  if (entry && hasUnsavedEdits(entry)) {
    scheduleSave(collectionId);
  } else if (hasLoaded) {
    forgetCollection(
      collectionId,
      'This collection was not found in your workspace. It may have been deleted on another device.'
    );
  } else if (error) {
    forgetCollection(collectionId, `Your documents could not be loaded: ${error}`);
  }
}

/** Brings the open collections in line with the open tabs and the stored documents. */
export function reconcileCollections(): void {
  if (isHostSyncOrAuthBusy()) return;
  const wanted = new Set(getHostTabs().flatMap(tab => tabCollectionId(tab) ?? []));
  const { open, problems } = useCollectionsStore.getState();
  for (const collectionId of new Set([...Object.keys(open), ...Object.keys(problems)])) {
    if (!wanted.has(collectionId)) forgetCollection(collectionId);
  }
  const documents = new Map(getCloudSyncState().documents.map(doc => [doc.id, doc]));
  for (const collectionId of wanted) {
    const document = documents.get(collectionId);
    if (!document) {
      followMissing(collectionId);
      continue;
    }
    if (!isCloudDocumentBeingDeleted(collectionId)) unmarkDeletedHere(collectionId);
    follow(collectionId, document);
  }
  syncRequestTabTitles();
}
