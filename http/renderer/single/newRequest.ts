import { listTabs } from '@host/renderer/tabs';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type { HttpVariable } from '@ext/http/shared/collection.types';
import { deleteItem, findRequest } from '@ext/http/shared/collectionEdits';
import {
  isFilledIn,
  newRequestItem,
  placeRequest,
  valuesWithVariables,
  type NewRequest
} from '@ext/http/shared/singleRequests';
import { flushCollection } from '../collections/collectionAutosave';
import { getOpenCollection } from '../collections/collections.store';
import { openRequestTab, REQUEST_TAB, type RequestTabPayload } from '../collections/collectionTabs';
import { selectItem } from '../collections/collectionViews.store';
import { changeCollection } from '../collections/storedCollections';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { hasHeldCredentials } from '../request/heldCredentials.store';
import type { RequestRef } from '../request/sends.store';
import { ensureDefaultCollection, isDefaultCollection } from './defaultCollection';

/** Adds a request to a collection and opens it. */
export async function addRequestTo(
  collectionId: string,
  content: NewRequest,
  variables: readonly HttpVariable[] = []
): Promise<RequestRef> {
  const requestId = crypto.randomUUID();
  const item = newRequestItem(requestId, content);
  const { environments } = useEnvironmentsStore.getState();
  const sentIn =
    content.environmentId === undefined
      ? undefined
      : findEnvironment(environments, content.environmentId);
  const values = valuesWithVariables(item, variables, sentIn);
  await changeCollection(collectionId, collection =>
    placeRequest(collection, { ...item, environment: { ...item.environment, values } })
  );
  selectItem(collectionId, requestId);
  openRequestTab(collectionId, requestId);
  return { collectionId, requestId };
}

/** Opens a new request that the user put in no collection: it goes into the default one. */
export const openNewRequest = async (
  content: NewRequest = {},
  /** Of the collection it was made in. */
  variables?: readonly HttpVariable[]
): Promise<RequestRef> => addRequestTo(await ensureDefaultCollection(), content, variables);

export async function startNewRequest(): Promise<void> {
  try {
    await openNewRequest();
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not make a request', message: errorMessage(err) });
  }
}

/** A request's tab was closed: one of the default collection that nothing was ever put into goes with it. */
export async function dropIfNeverFilled({
  collectionId,
  requestId
}: RequestTabPayload): Promise<void> {
  const collection = getOpenCollection(collectionId)?.collection;
  const item = collection && findRequest(collection, requestId);
  if (!item || !isDefaultCollection(collectionId)) return;
  if (isFilledIn(item) || hasHeldCredentials(collectionId, requestId)) return;
  // Once no tab shows the collection it is let go of, with what waits behind a save that is still running.
  await flushCollection(collectionId);
  await changeCollection(collectionId, now => {
    // It can have been opened again and written into while that was saved.
    const latest = findRequest(now, requestId);
    const isLeft =
      latest !== undefined &&
      !isFilledIn(latest) &&
      !hasHeldCredentials(collectionId, requestId) &&
      !listTabs(REQUEST_TAB).some(({ payload }) => payload.requestId === requestId);
    return isLeft ? deleteItem(now, requestId) : now;
  });
}
