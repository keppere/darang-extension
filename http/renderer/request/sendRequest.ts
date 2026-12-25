import { errorMessage } from '@shared/utils/errors';
import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { hasHeldCredentials, saveHeldCredentials } from './heldCredentials.store';
import { refuseSend, startSend, type RequestRef } from './sends.store';

/** A request as it is on screen now, with the environment chosen for its collection. */
function currentRequest({
  collectionId,
  requestId
}: RequestRef): Omit<HttpSendRequest, 'sendId'> | undefined {
  const collection = getOpenCollection(collectionId)?.collection;
  const item = collection && findRequest(collection, requestId);
  if (!item) return undefined;
  return {
    environmentId: getCollectionView(collectionId).environmentId,
    requestId,
    request: { ...item.request, auth: signInOf(collection, requestId) },
    collectionVariables: collection.variables
  };
}

/** Sends a request, after the credentials that were typed into it are saved as secrets of its environment. */
export async function sendRequest(ref: RequestRef): Promise<void> {
  const { collectionId, requestId } = ref;
  if (hasHeldCredentials(collectionId, requestId)) {
    const { environmentId } = getCollectionView(collectionId);
    if (environmentId === undefined) {
      refuseSend(
        ref,
        'Choose an environment first. The password, token or key you typed is saved in it before the request is sent.'
      );
      return;
    }
    try {
      await saveHeldCredentials(collectionId, requestId, environmentId);
    } catch (err) {
      refuseSend(ref, `The credential could not be saved in the environment: ${errorMessage(err)}`);
      return;
    }
  }
  const request = currentRequest(ref);
  if (request) await startSend(ref, request);
}
