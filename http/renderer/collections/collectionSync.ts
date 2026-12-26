import {
  getCloudSyncState,
  getHostTabs,
  isCloudDocumentDeletedHere,
  isHostSyncOrAuthBusy
} from '@host/renderer/cloudDocuments';
import type { CloudDocument } from '@shared/types/document.types';
import {
  emptyCollection,
  parseCollection,
  type ParsedCollection
} from '@ext/http/shared/collectionDocument';
import { scheduleSave } from './collectionAutosave';
import {
  forgetCollection,
  getOpenCollection,
  hasUnsavedEdits,
  isSameVersion,
  isScratch,
  patchCollection,
  showCollection,
  useCollectionsStore,
  type OpenCollection
} from './collections.store';
import { dropCollectionTabs, syncTabTitles, tabCollectionId } from './collectionTabs';
import { dropCollectionView, getCollectionView } from './collectionViews.store';
import { loadScratch } from '../request/scratch';
import { dropHeldCredentials } from '../request/heldCredentials.store';
import { dropSends } from '../request/sends.store';

const READ_PROBLEMS: Record<Extract<ParsedCollection, { ok: false }>['reason'], string> = {
  'not-json': 'The saved copy of this collection is damaged. It was left as it is.',
  'not-a-collection': 'This document does not hold a collection. It was left as it is.',
  'newer-version': 'It was saved by a later version of Darang. Update Darang to open it.'
};

/** Shows a stored document. One that cannot be read becomes a problem, never an empty collection saved over it. */
function load(
  collectionId: string,
  document: CloudDocument,
  replaced: OpenCollection['replaced']
): void {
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
    stored: { updatedAt: document.updatedAt, content: document.content },
    replaced
  });
}

function follow(collectionId: string, document: CloudDocument): void {
  const entry = getOpenCollection(collectionId);
  if (!entry) {
    load(collectionId, document, []);
    return;
  }
  if (entry.replaced.some(version => isSameVersion(version, document))) return;
  if (document.content === entry.baseText) {
    const { name, updatedAt, content } = document;
    if (name !== entry.name || updatedAt !== entry.stored.updatedAt) {
      patchCollection(collectionId, { name, stored: { updatedAt, content } });
    }
    return;
  }
  // Unsaved edits stay on screen. Their save is merged with what is stored now, and brings the result back.
  if (hasUnsavedEdits(entry)) scheduleSave(collectionId);
  else load(collectionId, document, entry.replaced);
}

/** Shows a stored collection at once, for a tab that is about to change to it. */
export function openStored(collectionId: string): void {
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  if (document && !getOpenCollection(collectionId)) load(collectionId, document, []);
}

function followMissing(collectionId: string): void {
  if (isCloudDocumentDeletedHere(collectionId)) {
    forgetCollection(collectionId);
    dropCollectionView(collectionId);
    dropCollectionTabs(collectionId);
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

const reconcileListeners = new Set<() => void>();

const isInTab = (collectionId: string): boolean =>
  getHostTabs().some(tab => tabCollectionId(tab) === collectionId);

/** Resolves once a tab loaded the collection. Rejects when it could not, or when no tab asks for it any more. */
export function whenLoaded(collectionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      const { open, problems } = useCollectionsStore.getState();
      if (collectionId in open) resolve();
      else if (collectionId in problems) reject(new Error(problems[collectionId]));
      else if (!isInTab(collectionId)) reject(new Error('Its collection is no longer open.'));
      else return;
      unsubscribe();
      reconcileListeners.delete(check);
    };
    const unsubscribe = useCollectionsStore.subscribe(check);
    // Closing the tab of a collection that never loaded changes nothing in the store.
    reconcileListeners.add(check);
    check();
  });
}

/** Brings the open collections in line with the open tabs and the stored documents. */
export function reconcileCollections(): void {
  if (isHostSyncOrAuthBusy()) return;
  const wanted = new Set(getHostTabs().flatMap(tab => tabCollectionId(tab) ?? []));
  const { open, problems } = useCollectionsStore.getState();
  for (const collectionId of new Set([...Object.keys(open), ...Object.keys(problems)])) {
    if (wanted.has(collectionId)) continue;
    forgetCollection(collectionId);
    dropSends(collectionId);
    dropHeldCredentials(collectionId);
  }
  const documents = new Map(getCloudSyncState().documents.map(doc => [doc.id, doc]));
  for (const collectionId of wanted) {
    if (isScratch(collectionId)) {
      loadScratch(collectionId);
      continue;
    }
    const document = documents.get(collectionId);
    if (!document) {
      followMissing(collectionId);
      continue;
    }
    follow(collectionId, document);
  }
  syncTabTitles();
  for (const listener of [...reconcileListeners]) listener();
}
