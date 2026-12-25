import type { HttpCollection, HttpExample, HttpField } from './collection.types';
import { COLLECTION_MAX_BYTES, collectionSize, serializeCollection } from './collectionDocument';
import { editRequestItem, findRequest } from './collectionEdits';
import { isCredentialHeader } from './headers';
import { historyUrl, maskedReplyText, maskHidden } from './historyTemplate';
import type { ShownHeader } from './send.types';
import { isCredentialName, maskKnownTokens } from './transfer/credentialNames';

/** A collection is one document, sent whole to every device. */
export const MAX_EXAMPLE_BODY = 64 * 1024;
export const MAX_EXAMPLES_BYTES = 512 * 1024;
export const MAX_EXAMPLES = 50;
/** Only a body that was read whole can be searched for credentials, and one beyond this takes too long. */
export const MAX_EXAMPLE_SOURCE = 5 * 1024 * 1024;
const MAX_HEADERS = 100;
const MAX_HEADER_LENGTH = 2000;
const MAX_NAME_LENGTH = 200;

export const EXAMPLE_LIMITS =
  'a request has 50 at most, and those of a collection may take up 512 KB together.';

/** What became of a body on its way into an example. */
export type ExampleBodyLoss = 'cut' | 'too-large' | 'credential';

export interface ExampleSource {
  id: string;
  name: string;
  status: number;
  statusText: string;
  headers: readonly ShownHeader[];
  /** All of it, secrets masked. Absent for a reply without a text body. */
  body?: string;
  /** The credentials typed into its request. */
  hidden?: readonly string[];
}

/** A server can repeat a credential anywhere, and a file can hold one anywhere. */
const shownText = (text: string, hidden: readonly string[], maxLength: number): string =>
  maskKnownTokens(maskHidden(text, hidden)).slice(0, maxLength);

function headersOf({ id, headers }: ExampleSource, hidden: readonly string[]): HttpField[] {
  const noSignIn = { method: '', url: '', params: [], headers: [] };
  return headers
    .filter(
      ({ name, value }) =>
        !/^set-cookie2?$/i.test(name) && !isCredentialHeader(name) && !isCredentialName(name, value)
    )
    .slice(0, MAX_HEADERS)
    .map(({ name, value }, index) => ({
      id: `${id}-${index}`,
      name: shownText(name, hidden, MAX_NAME_LENGTH),
      // A `Location` can hold a code or a token.
      value: maskKnownTokens(historyUrl(value, noSignIn, hidden)).slice(0, MAX_HEADER_LENGTH)
    }));
}

/** A reply as it is saved in a collection, which syncs and is given to others: without its cookies and credentials. */
export function makeExample(source: ExampleSource): {
  example: HttpExample;
  loss?: ExampleBodyLoss;
} {
  const { id, name, status, statusText, body, hidden = [] } = source;
  const example: HttpExample = {
    id,
    name: shownText(name.trim(), hidden, MAX_NAME_LENGTH) || 'Example',
    status,
    statusText: shownText(statusText, hidden, MAX_NAME_LENGTH),
    headers: headersOf(source, hidden)
  };
  if (body === undefined) return { example };
  if (body.length > MAX_EXAMPLE_SOURCE) return { example, loss: 'too-large' };
  const masked = maskedReplyText(body, hidden);
  if (masked === undefined) return { example, loss: 'credential' };
  if (masked.length <= MAX_EXAMPLE_BODY) return { example: { ...example, body: masked } };
  // Not through the middle of a character of two units.
  const start = masked.slice(0, MAX_EXAMPLE_BODY).replace(/[\uD800-\uDBFF]$/, '');
  return { example: { ...example, body: start, isCut: true }, loss: 'cut' };
}

const encoder = new TextEncoder();
export const sizeOfExample = (example: HttpExample): number =>
  encoder.encode(JSON.stringify(example)).length;

export function sizeOfExamples({ items }: HttpCollection): number {
  let size = 0;
  for (const item of items) {
    if (item.kind !== 'request') continue;
    for (const example of item.examples ?? []) size += sizeOfExample(example);
  }
  return size;
}

/** Adds examples to a request, or throws an error that says which limit they would pass. */
export function addExamples(
  collection: HttpCollection,
  requestId: string,
  added: readonly HttpExample[]
): HttpCollection {
  const count = (findRequest(collection, requestId)?.examples?.length ?? 0) + added.length;
  if (count > MAX_EXAMPLES) {
    throw new Error(`A request has ${MAX_EXAMPLES} examples at most. Delete one of them first.`);
  }
  const next = editRequestItem(collection, requestId, item => ({
    ...item,
    examples: [...(item.examples ?? []), ...added]
  }));
  if (added.length === 0) return next;
  if (sizeOfExamples(next) > MAX_EXAMPLES_BYTES) {
    throw new Error(
      'The examples of a collection may take up 512 KB together. Delete one of them first.'
    );
  }
  if (collectionSize(serializeCollection(next)).state === 'too-large') {
    const limit = (COLLECTION_MAX_BYTES / 1_000_000).toFixed(1);
    throw new Error(
      `With this example, the collection would be larger than ${limit} MB, the most that syncs.`
    );
  }
  return next;
}
