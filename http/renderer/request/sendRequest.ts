import { findRequest } from '@ext/http/shared/collectionEdits';
import { signInOf } from '@ext/http/shared/signIn';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { startSend, type RequestRef } from './sends.store';

/** Sends a request as it is on screen now, with the environment chosen for its collection. */
export async function sendRequest(ref: RequestRef): Promise<void> {
  const { collectionId, requestId } = ref;
  const collection = getOpenCollection(collectionId)?.collection;
  const item = collection && findRequest(collection, requestId);
  if (!item) return;
  await startSend(ref, {
    environmentId: getCollectionView(collectionId).environmentId,
    requestId,
    request: { ...item.request, auth: signInOf(collection, requestId) },
    collectionVariables: collection.variables
  });
}
