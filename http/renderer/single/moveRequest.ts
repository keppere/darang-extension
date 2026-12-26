import { createCloudDocumentRecord, upsertCloudDocument } from '@host/renderer/cloudDocuments';
import { listTabs, updateTabPayload } from '@host/renderer/tabs';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import {
  COLLECTION_TYPE,
  emptyCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { deleteItem, editRequestItem, findRequest } from '@ext/http/shared/collectionEdits';
import { placeRequest, valuesWithVariables } from '@ext/http/shared/singleRequests';
import { findPlacesOfSecrets, type PlaceOfSecret } from '@ext/http/shared/transfer/exportedSecrets';
import { isScratch } from '../collections/collections.store';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { changeCollection, readCollection } from '../collections/storedCollections';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { moveHeldCredentials } from '../request/heldCredentials.store';
import { readScratch, removeScratch } from '../request/scratch';
import { dropSends, type RequestRef } from '../request/sends.store';
import { ensureDefaultCollection } from './defaultCollection';

const sourceOf = (collectionId: string): HttpCollection | undefined =>
  isScratch(collectionId) ? readScratch(collectionId) : readCollection(collectionId);

/** One kept on this device takes along what it had from around it: the variables, and the environment. */
function withItsSurroundings(
  item: HttpRequestItem,
  { variables }: HttpCollection,
  environmentId: string | undefined,
  leftOutVariables: ReadonlySet<string>
): HttpRequestItem {
  const ownId = item.environment?.environmentId ?? environmentId;
  const { environments } = useEnvironmentsStore.getState();
  const sentIn = ownId === undefined ? undefined : findEnvironment(environments, ownId);
  return {
    ...item,
    environment: {
      ...item.environment,
      ...(ownId !== undefined && { environmentId: ownId }),
      values: valuesWithVariables(
        item,
        variables.filter(({ id }) => !leftOutVariables.has(id)),
        sentIn
      )
    }
  };
}

/**
 * Moves a request into another collection, under the same id: the files picked for it are remembered by that. It is taken
 * out of the old place only once the new one is stored, so a move that is interrupted can be done again.
 */
export async function moveRequest(
  from: RequestRef,
  collectionId: string,
  /** By id, of one that is kept on this device. */
  leftOutVariables: ReadonlySet<string> = new Set()
): Promise<void> {
  const { requestId } = from;
  const outerId = getCollectionView(from.collectionId).environmentId;
  const read = (): HttpRequestItem | undefined => {
    const source = sourceOf(from.collectionId);
    const item = source && findRequest(source, requestId);
    return item && isScratch(from.collectionId)
      ? withItsSurroundings(item, source, outerId, leftOutVariables)
      : item;
  };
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
  if (outerId !== undefined && getCollectionView(collectionId).environmentId === undefined) {
    if (!isScratch(from.collectionId)) chooseEnvironment(collectionId, outerId);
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
    if (secrets.length > 0) {
      const isConfirmed = await hostDialogs.confirm({
        title: 'Move it without these variables?',
        message: `${secrets.map(({ label }) => label).join(', ')}: this holds a password or key as plain text, which would sync with the collection. Make it a secret of an environment to go on using it.`,
        confirmText: 'Move Without'
      });
      if (!isConfirmed) return;
    }
    const leftOut = new Set(secrets.map(({ key }) => key.slice(VARIABLE_KEY.length)));
    await moveRequest(from, collectionId ?? (await ensureDefaultCollection()), leftOut);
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
