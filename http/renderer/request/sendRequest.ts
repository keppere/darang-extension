import { errorMessage } from '@shared/utils/errors';
import { VARIABLE_REFERENCE } from '@ext/http/shared/variables';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { suggestedFileName } from '../response/replyTexts';
import {
  forgottenCredential,
  hasHeldCredentials,
  NO_ENVIRONMENT_FOR_CREDENTIAL,
  saveHeldCredentials
} from './heldCredentials.store';
import { sendingOf, type Sending } from './sendingOf';
import { refuseSend, startSend, type RequestRef } from './sends.store';

/** A request as it is on screen now, with the environment chosen for its collection. */
function currentRequest(ref: RequestRef): Sending | undefined {
  const collection = getOpenCollection(ref.collectionId)?.collection;
  return (
    collection && sendingOf(collection, ref, getCollectionView(ref.collectionId).environmentId)
  );
}

/** The same request, once the credentials that were typed into it are secrets of its environment. */
async function withSavedCredentials(ref: RequestRef, sending: Sending): Promise<Sending> {
  const { collectionId, requestId } = ref;
  if (sending.environmentId === undefined) throw new Error(NO_ENVIRONMENT_FOR_CREDENTIAL);
  try {
    await saveHeldCredentials(collectionId, requestId, sending.chosen?.outerId);
  } catch (err) {
    throw new Error(`The credential could not be saved in the environment: ${errorMessage(err)}`, {
      cause: err
    });
  }
  const saved = currentRequest(ref);
  const isSame =
    saved?.environmentId === sending.environmentId && hasSameValues(sending.values, saved?.values);
  if (!saved || !isSame || hasHeldCredentials(collectionId, requestId)) {
    throw new Error('The request was changed while it was being sent. Send it again.');
  }
  const { headers, auth } = saved.request;
  return { ...sending, values: saved.values, request: { ...sending.request, headers, auth } };
}

const PURE_REFERENCE = new RegExp(`^${VARIABLE_REFERENCE.source}$`);

/** Whether only empty values changed, each to a reference: it had a typed credential, and now names its secret. */
export function hasSameValues(
  before: Sending['values'] = [],
  after: Sending['values'] = []
): boolean {
  return (
    before.length === after.length &&
    before.every(({ id, name, value, enabled }, index) => {
      const now = after[index];
      const isSameValue = now.value === value || (value === '' && PURE_REFERENCE.test(now.value));
      return now.id === id && now.name === name && now.enabled === enabled && isSameValue;
    })
  );
}

export interface SendOptions {
  /** Asks for a file first, and writes the reply to it. */
  isDownload?: boolean;
}

/** Sends a request as it is on screen now. Credentials that were typed into it are saved first. */
export async function sendRequest(
  ref: RequestRef,
  { isDownload = false }: SendOptions = {}
): Promise<void> {
  const current = currentRequest(ref);
  if (!current) return;
  const forgotten = forgottenCredential(ref.collectionId, ref.requestId);
  if (forgotten !== undefined) {
    refuseSend(ref, forgotten);
    return;
  }
  const sending: Sending = {
    ...current,
    download: isDownload ? { suggestedName: suggestedFileName(current.request) } : undefined
  };
  const isComplete = !hasHeldCredentials(ref.collectionId, ref.requestId);
  await startSend(ref, sending, isComplete ? undefined : () => withSavedCredentials(ref, sending));
}
