import { isRecord } from '@shared/utils/guards';
import type { HttpCollection, HttpExample } from '@ext/http/shared/collection.types';
import { COLLECTION_WARN_BYTES, serializeCollection } from '@ext/http/shared/collectionDocument';
import type { SecretValue } from '@ext/http/shared/environment';
import {
  makeExample,
  MAX_EXAMPLES,
  MAX_EXAMPLES_BYTES,
  sizeOfExample,
  type ExampleBodyLoss
} from '@ext/http/shared/examples';
import { readKvFields, type CollectionReadContext } from './collectionJsonParts';
import type { ImportNote } from './importResult';
import { readScalarText } from './textHelpers';

const encoder = new TextEncoder();

function readExample(
  raw: Record<string, unknown>,
  id: string,
  ctx: CollectionReadContext,
  hidden: readonly string[]
): ReturnType<typeof makeExample> {
  const { code } = raw;
  const statusText = readScalarText(raw.status);
  return makeExample({
    id,
    name: readScalarText(raw.name),
    status:
      typeof code === 'number' && Number.isInteger(code) && code > 0 && code < 1000 ? code : 0,
    statusText,
    headers: readKvFields(raw.header, ctx, 'exh'),
    body: typeof raw.body === 'string' && raw.body !== '' ? raw.body : undefined,
    hidden
  });
}

/** Adds the saved replies of a file to its requests, as many as a collection may hold. */
export function addExamples(
  collection: HttpCollection,
  ctx: CollectionReadContext,
  secrets: readonly SecretValue[]
): { collection: HttpCollection; notes: ImportNote[] } {
  if (ctx.responses.size === 0) return { collection, notes: [] };
  const hidden = secrets.map(({ value }) => value).filter(Boolean);
  // A file that would sync without its examples must not stay on this device because of them.
  const taken = encoder.encode(serializeCollection(collection)).length;
  let room = Math.min(MAX_EXAMPLES_BYTES, COLLECTION_WARN_BYTES - taken);
  let leftOut = 0;
  let nextExample = 1;
  const losses: Record<ExampleBodyLoss, number> = { cut: 0, 'too-large': 0, credential: 0 };
  const items = collection.items.map(item => {
    const responses = item.kind === 'request' && ctx.responses.get(item.id);
    if (!responses) return item;
    const examples: HttpExample[] = [];
    for (const raw of responses) {
      if (!isRecord(raw) || examples.length >= MAX_EXAMPLES || room <= 0) {
        leftOut++;
        continue;
      }
      const { example, loss } = readExample(raw, `ex_${nextExample++}`, ctx, hidden);
      const size = sizeOfExample(example);
      if (size > room) {
        leftOut++;
        continue;
      }
      room -= size;
      if (loss) losses[loss]++;
      examples.push(example);
    }
    return { ...item, examples };
  });
  const withoutBody = losses['too-large'] + losses.credential;
  const notes: ImportNote[] = [];
  if (leftOut > 0) notes.push({ kind: 'examples-left-out', count: leftOut });
  if (losses.cut > 0) notes.push({ kind: 'example-bodies-cut', count: losses.cut });
  if (withoutBody > 0) notes.push({ kind: 'example-bodies-left-out', count: withoutBody });
  return { collection: { ...collection, items }, notes };
}
