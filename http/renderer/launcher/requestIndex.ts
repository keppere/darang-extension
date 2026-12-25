import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { create } from 'zustand';
import type { CloudDocument } from '@shared/types/document.types';
import { yieldToEventLoop } from '@shared/utils/async';
import { parseCollection } from '@ext/http/shared/collectionDocument';

/** A request of a saved collection, as the launcher finds it. */
export interface IndexedRequest {
  collectionId: string;
  requestId: string;
  name: string;
  method: string;
  url: string;
  /** What is searched, in lower case. */
  text: string;
}

type IndexedDocument = Pick<CloudDocument, 'id' | 'content'>;

interface IndexedCollection {
  /** The text it was read from. */
  content: string;
  requests: readonly IndexedRequest[];
}

const MAX_RESULTS = 20;

const useRequestIndexStore = create<{ collections: ReadonlyMap<string, IndexedCollection> }>(
  () => ({ collections: new Map() })
);

export const requestIndex = (): ReadonlyMap<string, IndexedCollection> =>
  useRequestIndexStore.getState().collections;

export const useRequestIndex = (): ReadonlyMap<string, IndexedCollection> =>
  useRequestIndexStore(s => s.collections);

function requestsOf({ id, content }: IndexedDocument): IndexedRequest[] {
  const parsed = content ? parseCollection(content) : undefined;
  // One that cannot be read says so in its tab.
  if (!parsed?.ok) return [];
  return parsed.collection.items.flatMap(item => {
    if (item.kind !== 'request') return [];
    const { url } = item.request;
    const method = methodLabelOf(item.request);
    const text = `${item.name} ${method} ${url}`.toLowerCase();
    return [{ collectionId: id, requestId: item.id, name: item.name, method, url, text }];
  });
}

let latestRun = 0;

/** Reads the collections that are new or changed, one at a time, so that typing goes on. A newer call takes over. */
export async function indexRequests(documents: readonly IndexedDocument[]): Promise<void> {
  const run = ++latestRun;
  // Another account's collections, or deleted ones, are let go of.
  const wanted = new Set(documents.map(({ id }) => id));
  const kept = [...requestIndex()].filter(([id]) => wanted.has(id));
  if (kept.length < requestIndex().size) {
    useRequestIndexStore.setState({ collections: new Map(kept) });
  }
  for (const document of documents) {
    const content = document.content ?? '';
    if (requestIndex().get(document.id)?.content === content) continue;
    await yieldToEventLoop();
    if (run !== latestRun) return;
    const indexed = { content, requests: requestsOf(document) };
    useRequestIndexStore.setState({
      collections: new Map([...requestIndex(), [document.id, indexed]])
    });
  }
}

/** The requests that hold every word of the query, those with it in their name first. */
export function findRequests(
  collections: ReadonlyMap<string, IndexedCollection>,
  documentIds: readonly string[],
  query: string
): IndexedRequest[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const byName: IndexedRequest[] = [];
  const others: IndexedRequest[] = [];
  for (const id of documentIds) {
    for (const request of collections.get(id)?.requests ?? []) {
      if (!words.every(word => request.text.includes(word))) continue;
      const name = request.name.toLowerCase();
      (words.every(word => name.includes(word)) ? byName : others).push(request);
    }
  }
  return [...byName, ...others].slice(0, MAX_RESULTS);
}
