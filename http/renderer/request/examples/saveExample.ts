import { findRequest } from '@ext/http/shared/collectionEdits';
import {
  addExamples,
  makeExample,
  MAX_EXAMPLE_SOURCE,
  type ExampleBodyLoss
} from '@ext/http/shared/examples';
import { historyTemplate } from '@ext/http/shared/historyTemplate';
import type { HttpReply } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import {
  editCollection,
  getOpenCollection
} from '@ext/http/renderer/collections/collections.store';
import { httpApi } from '@ext/http/renderer/http.api';
import type { RequestRef } from '../sends.store';

const LOSS_TEXTS: Record<ExampleBodyLoss, string> = {
  cut: 'Only the first 64 KB of the body were kept.',
  'too-large': 'It has no body: one larger than 5 MB cannot be searched for credentials.',
  credential: 'It has no body: that holds a credential which cannot be masked for certain.'
};

/** Saves a reply with its request. Answers with what the user should know about it. */
export async function saveExample(
  { collectionId, requestId }: RequestRef,
  { replyId, status, statusText, headers, body }: HttpReply,
  name: string
): Promise<string | undefined> {
  const hasBody = body.isText && body.size > 0 && body.savedTo === undefined;
  const isWhole = body.problem === undefined;
  const isReadable = hasBody && isWhole && body.size <= MAX_EXAMPLE_SOURCE;
  const text = isReadable ? (await httpApi.readBody(replyId, 0, body.size)).text : undefined;
  const collection = getOpenCollection(collectionId)?.collection;
  const item = collection && findRequest(collection, requestId);
  if (!item) throw new Error('The request it belongs to is gone.');
  const { example, loss } = makeExample({
    id: crypto.randomUUID(),
    name,
    status,
    statusText,
    headers,
    body: text,
    hidden: historyTemplate({ ...item.request, auth: signInOf(collection, requestId) }).hidden
  });
  editCollection(collectionId, current => addExamples(current, requestId, [example]));
  if (hasBody && !isWhole) return 'It has no body: the reply did not come whole.';
  if (hasBody && !isReadable) return LOSS_TEXTS['too-large'];
  return loss && LOSS_TEXTS[loss];
}
