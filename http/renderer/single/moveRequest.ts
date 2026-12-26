import { createCloudDocumentRecord, upsertCloudDocument } from '@host/renderer/cloudDocuments';
import { listTabs, updateTabPayload } from '@host/renderer/tabs';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import {
  COLLECTION_TYPE,
  emptyCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { deleteItem, editRequestItem, findRequest } from '@ext/http/shared/collectionEdits';
import { placeRequest } from '@ext/http/shared/singleRequests';
import { findPlacesOfSecrets, type PlaceOfSecret } from '@ext/http/shared/transfer/exportedSecrets';
import { isScratch } from '../collections/collections.store';
import { openStored } from '../collections/collectionSync';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { changeCollection, readCollection } from '../collections/storedCollections';
import { useEnvironmentsStore } from '../environments.store';
import { moveHeldCredentials } from '../request/heldCredentials.store';
import { readScratch, removeScratch } from '../request/scratch';
import { dropSends, moveSends, type RequestRef } from '../request/sends.store';
import { ensureDefaultCollection } from './defaultCollection';
import { isSamePlan, planMove, type MovePlan } from './planMove';

/** The credentials a request that is kept on this device holds as plain text, which must not get into a document that syncs. */
export function secretsInScratch(collectionId: string): PlaceOfSecret[] {
  const scratch = readScratch(collectionId);
  return scratch ? findPlacesOfSecrets(scratch) : [];
}

const VARIABLE_KEY = 'variable:';

/** Rejects a move that would write a credential into the collection. One in a variable stays behind instead. */
function refuseTypedSecrets({ collectionId }: RequestRef): void {
  if (!isScratch(collectionId)) return;
  if (secretsInScratch(collectionId).some(({ key }) => !key.startsWith(VARIABLE_KEY))) {
    throw new Error(
      'It holds a password or key as plain text, which would sync with the collection. Open it, and make that a secret of an environment first.'
    );
  }
}

function planNow(from: RequestRef, collectionId?: string): MovePlan {
  refuseTypedSecrets(from);
  const plan = planMove(from, collectionId);
  if (!plan) throw new Error('This request no longer exists.');
  return plan;
}

/**
 * Moves a request into another collection as it was agreed to, under the same id: the files picked for it are remembered
 * by that. It is taken out of the old place only once the new one is stored, so a move that is interrupted can be done again.
 */
export async function moveRequest(
  from: RequestRef,
  collectionId: string,
  agreed: MovePlan
): Promise<void> {
  const { requestId } = from;
  // Taking it out of the old place would take it out of the new one.
  if (from.collectionId === collectionId) return;
  const itemNow = () => {
    const now = planNow(from, collectionId);
    if (!isSamePlan(agreed, now)) {
      throw new Error(
        'What the move would change is not what it was before. Move the request again.'
      );
    }
    return now.item;
  };
  let placed = itemNow();
  const target = readCollection(collectionId);
  const wasThere = target !== undefined && findRequest(target, requestId) !== undefined;
  await changeCollection(collectionId, current => placeRequest(current, placed));
  try {
    // It can have been edited each time it was being stored.
    for (let now = itemNow(); JSON.stringify(now) !== JSON.stringify(placed); now = itemNow()) {
      placed = now;
      await changeCollection(collectionId, current =>
        editRequestItem(current, requestId, ({ parentId, name }) => ({ ...now, parentId, name }))
      );
    }
  } catch (err) {
    if (!wasThere) await changeCollection(collectionId, current => deleteItem(current, requestId));
    throw err;
  }
  moveHeldCredentials(
    { collectionId: from.collectionId, itemId: requestId },
    { collectionId, itemId: requestId }
  );
  const itsTabs = listTabs(REQUEST_TAB).filter(
    ({ payload }) => payload.collectionId === from.collectionId && payload.requestId === requestId
  );
  if (itsTabs.length > 0) {
    openStored(collectionId);
    moveSends(from, { collectionId, requestId });
  } else {
    dropSends(from.collectionId, new Set([requestId]));
  }
  for (const { tabId } of itsTabs) {
    updateTabPayload(tabId, REQUEST_TAB, () => ({ collectionId, requestId }));
  }
  if (isScratch(from.collectionId)) {
    removeScratch(from.collectionId);
    return;
  }
  await changeCollection(from.collectionId, source => deleteItem(source, requestId));
}

/** Which environment is production has to be known, and must not be an old answer. */
async function loadEnvironments(): Promise<void> {
  await useEnvironmentsStore.getState().load();
  if (!useEnvironmentsStore.getState().hasLoaded) {
    throw new Error('Your environments could not be read. Try again.');
  }
}

/** Asks about everything that the request would be sent with differently. */
const confirmMove = async ({ changes }: MovePlan): Promise<boolean> =>
  changes.length === 0 ||
  hostDialogs.confirm({
    title: 'Move the request?',
    message: changes.join('\n\n'),
    confirmText: 'Move'
  });

/** Runs a move of the user's own, and tells what stands in its way. */
async function tellFailure(move: () => Promise<void>): Promise<void> {
  try {
    await move();
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not move the request', message: errorMessage(err) });
  }
}

/** The user's own move, without a collection to the default one. */
export const moveRequestTo = (from: RequestRef, collectionId?: string): Promise<void> =>
  tellFailure(async () => {
    if (from.collectionId === collectionId) return;
    refuseTypedSecrets(from);
    await loadEnvironments();
    const target = collectionId ?? (await ensureDefaultCollection());
    const plan = planNow(from, target);
    if (await confirmMove(plan)) await moveRequest(from, target, plan);
  });

/** Asks for the name of a new collection, and moves the request there. It is made once nothing stands in the way. */
export const moveRequestToNew = (from: RequestRef): Promise<void> =>
  tellFailure(async () => {
    refuseTypedSecrets(from);
    const answer = await hostDialogs.prompt({
      title: 'New Collection',
      message: 'Enter a name:',
      promptDefaultValue: 'New collection',
      confirmText: 'Create',
      cancelText: 'Cancel'
    });
    const name = answer?.trim();
    if (!name) return;
    await loadEnvironments();
    const plan = planNow(from);
    if (!(await confirmMove(plan))) return;
    const document = await createCloudDocumentRecord({
      name,
      type: COLLECTION_TYPE,
      content: serializeCollection(emptyCollection())
    });
    upsertCloudDocument(document);
    await moveRequest(from, document.id, plan);
  });
