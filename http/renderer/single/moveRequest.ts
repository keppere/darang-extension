import { createCloudDocumentRecord, upsertCloudDocument } from '@host/renderer/cloudDocuments';
import { listTabs, updateTabPayload } from '@host/renderer/tabs';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import {
  COLLECTION_TYPE,
  emptyCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { deleteItem, editRequestItem } from '@ext/http/shared/collectionEdits';
import { placeRequest } from '@ext/http/shared/singleRequests';
import { findPlacesOfSecrets, type PlaceOfSecret } from '@ext/http/shared/transfer/exportedSecrets';
import { isScratch } from '../collections/collections.store';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { changeCollection } from '../collections/storedCollections';
import { moveHeldCredentials } from '../request/heldCredentials.store';
import { readScratch, removeScratch } from '../request/scratch';
import { dropSends, type RequestRef } from '../request/sends.store';
import { ensureDefaultCollection } from './defaultCollection';
import { planMove } from './planMove';

/**
 * Moves a request into another collection, under the same id: the files picked for it are remembered by that. It is taken
 * out of the old place only once the new one is stored, so a move that is interrupted can be done again.
 */
export async function moveRequest(from: RequestRef, collectionId: string): Promise<void> {
  const { requestId } = from;
  const read = () => planMove(from, collectionId)?.item;
  const item = read();
  if (!item) throw new Error('This request no longer exists.');
  await changeCollection(collectionId, target => placeRequest(target, item));

  // It can have been edited while it was being stored.
  const now = read();
  if (now && JSON.stringify(now) !== JSON.stringify(item)) {
    await changeCollection(collectionId, target =>
      editRequestItem(target, requestId, ({ parentId, name }) => ({ ...now, parentId, name }))
    );
  }
  moveHeldCredentials(
    { collectionId: from.collectionId, itemId: requestId },
    { collectionId, itemId: requestId }
  );
  for (const { tabId, payload } of listTabs(REQUEST_TAB)) {
    if (payload.collectionId !== from.collectionId || payload.requestId !== requestId) continue;
    updateTabPayload(tabId, REQUEST_TAB, () => ({ collectionId, requestId }));
  }
  if (isScratch(from.collectionId)) {
    removeScratch(from.collectionId);
    return;
  }
  dropSends(from.collectionId, new Set([requestId]));
  await changeCollection(from.collectionId, source => deleteItem(source, requestId));
}

/** The credentials a request that is kept on this device holds as plain text, which must not get into a document that syncs. */
export function secretsInScratch(collectionId: string): PlaceOfSecret[] {
  const scratch = readScratch(collectionId);
  return scratch ? findPlacesOfSecrets(scratch) : [];
}

const VARIABLE_KEY = 'variable:';

/**
 * The user's own move, without a collection to the default one. Asks about what must not come along, and tells what stands
 * in its way.
 */
export async function moveRequestTo(from: RequestRef, collectionId?: string): Promise<void> {
  try {
    const secrets = isScratch(from.collectionId) ? secretsInScratch(from.collectionId) : [];
    if (secrets.some(({ key }) => !key.startsWith(VARIABLE_KEY))) {
      throw new Error(
        'It holds a password or key as plain text, which would sync with the collection. Open it, and make that a secret of an environment first.'
      );
    }
    const target = collectionId ?? (await ensureDefaultCollection());
    const changes = planMove(from, target)?.changes ?? [];
    if (changes.length > 0) {
      const isConfirmed = await hostDialogs.confirm({
        title: 'Move the request?',
        message: changes.join('\n\n'),
        confirmText: 'Move'
      });
      if (!isConfirmed) return;
    }
    await moveRequest(from, target);
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not move the request', message: errorMessage(err) });
  }
}

/** Asks for the name of a new collection, and moves the request there. */
export async function moveRequestToNew(from: RequestRef): Promise<void> {
  const answer = await hostDialogs.prompt({
    title: 'New Collection',
    message: 'Enter a name:',
    promptDefaultValue: 'New collection',
    confirmText: 'Create',
    cancelText: 'Cancel'
  });
  const name = answer?.trim();
  if (!name) return;
  try {
    const document = await createCloudDocumentRecord({
      name,
      type: COLLECTION_TYPE,
      content: serializeCollection(emptyCollection())
    });
    upsertCloudDocument(document);
    await moveRequestTo(from, document.id);
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not make the collection', message: errorMessage(err) });
  }
}
