import {
  createCloudDocumentRecord,
  getCloudSyncState,
  openHostCloudDocumentTab,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import {
  COLLECTION_TYPE,
  emptyCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import {
  addRequest,
  editRequestItem,
  findRequest,
  freeName
} from '@ext/http/shared/collectionEdits';
import { addExamples } from '@ext/http/shared/examples';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import {
  editCollection,
  getOpenCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { closeRequestTabs, showInCollection } from '../collections/collectionTabs';
import { moveHeldCredentials } from './heldCredentials.store';
import { removeScratch } from './scratch';
import type { RequestRef } from './sends.store';

const LOAD_TIMEOUT_MS = 10_000;

/** Waits for a collection whose tab was just opened. */
function whenOpen(collectionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const problem = useCollectionsStore.getState().problems[collectionId];
      if (getOpenCollection(collectionId)) resolve();
      else if (problem !== undefined) reject(new Error(problem));
      else return false;
      return true;
    };
    if (check()) return;
    const stop = () => {
      clearTimeout(timer);
      unsubscribe();
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error('The collection did not open in time. The request is still in this tab.'));
    }, LOAD_TIMEOUT_MS);
    const unsubscribe = useCollectionsStore.subscribe(() => {
      if (check()) stop();
    });
  });
}

/** Puts a request that is in no collection into one, and shows it there. Its own tab is closed once it is in. */
export async function saveScratchTo(from: RequestRef, collectionId: string): Promise<void> {
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  if (!document) throw new Error('This collection no longer exists.');
  openHostCloudDocumentTab(collectionId, document.name, COLLECTION_TYPE, document.content ?? '');
  await whenOpen(collectionId);
  // Read only now: it can have been edited while the collection was opening.
  const source = getOpenCollection(from.collectionId)?.collection;
  const item = source && findRequest(source, from.requestId);
  if (!item) return;
  // Under the same id: the files that were picked for it are remembered by that.
  const { requestId } = from;
  const {
    request,
    docs,
    checks = [],
    captures = [],
    scripts = {},
    examples = [],
    environment
  } = item;
  // Throws when the collection has no room for the examples: the request then stays where it is.
  editCollection(collectionId, collection =>
    addExamples(
      editRequestItem(
        addRequest(collection, { id: requestId, name: freeName(collection, undefined, item.name) }),
        requestId,
        added => ({
          ...added,
          request,
          docs,
          checks,
          captures,
          scripts,
          environment: environment ?? added.environment
        })
      ),
      requestId,
      examples
    )
  );
  moveHeldCredentials(
    { collectionId: from.collectionId, itemId: from.requestId },
    { collectionId, itemId: requestId }
  );
  const { environmentId } = getCollectionView(from.collectionId);
  if (environmentId !== undefined && getCollectionView(collectionId).environmentId === undefined) {
    chooseEnvironment(collectionId, environmentId);
  }
  showInCollection(collectionId, requestId);
  // Before the tab closes, which would ask about a request that is in no collection.
  removeScratch(from.collectionId);
  closeRequestTabs(from.collectionId);
}

export async function saveScratchToNew(from: RequestRef, name: string): Promise<void> {
  const document = await createCloudDocumentRecord({
    name,
    type: COLLECTION_TYPE,
    content: serializeCollection(emptyCollection())
  });
  upsertCloudDocument(document);
  await saveScratchTo(from, document.id);
}
