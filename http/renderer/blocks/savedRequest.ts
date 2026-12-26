import type { CloudDocument } from '@shared/types/document.types';
import type { RequestReference } from '@ext/http/shared/blocks/requestReference';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, parseCollection } from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';

/** A request that a block or a widget names, in the collection it is saved in. */
export type SavedRequest =
  | { kind: 'not-chosen' }
  | { kind: 'loading' }
  | { kind: 'missing'; message: string }
  | {
      kind: 'found';
      collectionId: string;
      collectionName: string;
      collection: HttpCollection;
      item: HttpRequestItem;
    };

export interface CollectionSource {
  documents: readonly Pick<CloudDocument, 'id' | 'type' | 'name' | 'content'>[];
  /** Until then, a collection that is not there may still come. */
  hasLoaded: boolean;
}

export const NO_COLLECTION =
  'The collection of this request is not here. It was deleted, or it is in another workspace.';
const ONLY_IN_ITS_TAB = 'This request opens a WebSocket, which works only in its own tab.';
const NO_REQUEST = 'This request is not in its collection any more.';
export const NO_ENVIRONMENT = 'The environment of this request is not here. Choose another one.';

/** Read from the saved collection, so that a half-typed edit in its tab is not sent. */
export function savedRequest(
  { collectionId, requestId }: RequestReference,
  { documents, hasLoaded }: CollectionSource
): SavedRequest {
  if (collectionId === undefined || requestId === undefined) return { kind: 'not-chosen' };
  const document = documents.find(
    ({ id, type }) => id === collectionId && type === COLLECTION_TYPE
  );
  if (!document)
    return hasLoaded ? { kind: 'missing', message: NO_COLLECTION } : { kind: 'loading' };
  const parsed = parseCollection(document.content);
  if (!parsed.ok) {
    return { kind: 'missing', message: `The collection “${document.name}” cannot be read.` };
  }
  const item = findRequest(parsed.collection, requestId);
  if (!item) return { kind: 'missing', message: NO_REQUEST };
  if (item.request.socket) return { kind: 'missing', message: ONLY_IN_ITS_TAB };
  return {
    kind: 'found',
    collectionId,
    collectionName: document.name,
    collection: parsed.collection,
    item
  };
}

export const HELD_CREDENTIAL =
  'A credential that was typed into this request is not saved yet. Send the request from its own tab once, which saves it in the environment.';
