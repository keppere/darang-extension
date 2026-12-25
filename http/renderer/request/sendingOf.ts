import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import { isScratch } from '../collections/collections.store';
import { getReplyLimit } from './replyLimit.store';

export type Sending = Omit<HttpSendRequest, 'sendId'>;

/** A request of a collection as it is sent, its sign-in resolved, or nothing when it is not in there. */
export function sendingOf(
  collection: HttpCollection,
  { collectionId, requestId }: { collectionId: string; requestId: string },
  environmentId: string | undefined
): Sending | undefined {
  const item = findRequest(collection, requestId);
  return (
    item && {
      environmentId,
      requestId,
      request: { ...item.request, auth: signInOf(collection, requestId) },
      collectionVariables: collection.variables,
      checks: item.checks,
      captures: item.captures,
      scripts: item.scripts,
      collectionId: isScratch(collectionId) ? undefined : collectionId,
      name: item.name,
      maxBodyBytes: getReplyLimit()
    }
  );
}
