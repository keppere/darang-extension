import { errorMessage } from '@shared/utils/errors';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { suggestedFileName } from '../response/replyTexts';
import {
  credentialTargets,
  forgottenCredential,
  hasHeldCredentials,
  NO_ENVIRONMENT_FOR_CREDENTIAL,
  saveHeldCredentials,
  writtenFor,
  type CredentialTargets
} from './heldCredentials.store';
import { sendingOf, type Sending } from './sendingOf';
import { withReferences, type WrittenReferences } from './writtenReferences';
import { refuseSend, startSend, type RequestRef } from './sends.store';

/** A request as it is on screen now, with the environment chosen for its collection. */
function currentRequest(ref: RequestRef): Sending | undefined {
  const collection = getOpenCollection(ref.collectionId)?.collection;
  return (
    collection && sendingOf(collection, ref, getCollectionView(ref.collectionId).environmentId)
  );
}

const CHANGED = 'The request was changed while it was being sent. Send it again.';

/** The same request, once the credentials that were typed into it are secrets of its environment. */
async function withSavedCredentials(
  ref: RequestRef,
  sending: Sending,
  targets: CredentialTargets
): Promise<Sending> {
  const { collectionId, requestId } = ref;
  if (sending.environmentId === undefined) throw new Error(NO_ENVIRONMENT_FOR_CREDENTIAL);
  if (!isAsAgreed(sending, currentRequest(ref))) throw new Error(CHANGED);
  let written: WrittenReferences;
  try {
    const { chosen } = sending;
    const saved = await saveHeldCredentials(collectionId, requestId, chosen?.outerId, targets);
    written = writtenFor(collectionId, requestId, saved);
  } catch (err) {
    throw new Error(`The credential could not be saved in the environment: ${errorMessage(err)}`, {
      cause: err
    });
  }
  const complete = { ...sending, ...withReferences(sending, written) };
  if (!isAsAgreed(complete, currentRequest(ref)) || hasHeldCredentials(collectionId, requestId)) {
    throw new Error(CHANGED);
  }
  return complete;
}

/** Whether a request still goes to the same environment, with the same credentials and values. */
function isAsAgreed(agreed: Sending, now: Sending | undefined): boolean {
  const parts = ({ environmentId, request: { headers, auth }, values }: Sending) =>
    JSON.stringify([environmentId, headers, auth, values]);
  return now !== undefined && parts(agreed) === parts(now);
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
  const targets = credentialTargets(ref.collectionId, ref.requestId, current.chosen?.outerId);
  const isComplete = targets.size === 0;
  await startSend(
    ref,
    sending,
    isComplete ? undefined : () => withSavedCredentials(ref, sending, targets)
  );
}
