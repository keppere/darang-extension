import { openHostCloudDocumentTab } from '@host/renderer/cloudDocuments';
import type { HttpRequestItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { getOpenCollection } from '../collections/collections.store';
import { whenLoaded } from '../collections/collectionSync';
import { showInCollection } from '../collections/collectionTabs';
import { collectionNamed } from './namedCollection';

/** The request as it is on screen now. */
export function requestNow(collectionId: string, requestId: string): HttpRequestItem {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) throw new Error('The collection is no longer open.');
  const item = findRequest(collection, requestId);
  if (!item) throw new Error(`That collection has no request with the id "${requestId}".`);
  return item;
}

/** Shows a saved request, so that the user sees what a proposal is about. */
export async function showRequest(
  collectionId: string,
  requestId: string
): Promise<HttpRequestItem> {
  const { name, content } = collectionNamed(collectionId);
  openHostCloudDocumentTab(collectionId, name, COLLECTION_TYPE, content ?? '');
  await whenLoaded(collectionId);
  const item = requestNow(collectionId, requestId);
  showInCollection(collectionId, requestId);
  return item;
}
