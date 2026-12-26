import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { resolveItemEnvironment, type ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import { isScratch } from '../collections/collections.store';
import { getReplyLimit } from './replyLimit.store';

export type Sending = Omit<HttpSendRequest, 'sendId'> & {
  /** Where its environment is from. Without it, the user named the environment for this very send. */
  chosen?: ItemEnvironment;
};

/**
 * A request of a collection as it is sent, its sign-in and environment resolved, or nothing when it is not in there.
 * `outerId` is the environment of the collection, or of the block or widget that sends it.
 */
export function sendingOf(
  collection: HttpCollection,
  { collectionId, requestId }: { collectionId: string; requestId: string },
  outerId: string | undefined
): Sending | undefined {
  const item = findRequest(collection, requestId);
  const chosen = resolveItemEnvironment(collection, requestId, outerId);
  return (
    item && {
      environmentId: chosen.environmentId,
      values: chosen.values,
      chosen,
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
