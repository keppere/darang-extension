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

export const useRequestIndex = (): ReadonlyMap<string, IndexedCollection> =>
  useRequestIndexStore(s => s.collections);

function requestsOf({ id, content }: IndexedDocument): IndexedRequest[] {
  const parsed = content ? parseCollection(content) : undefined;
  // One that cannot be read says so in its tab.
  if (!parsed?.ok) return [];
  return parsed.collection.items.flatMap(item => {
    if (item.kind !== 'request') return [];
    const { method, url } = item.request;
    const text = `${item.name} ${method} ${url}`.toLowerCase();
    return [{ collectionId: id, requestId: item.id, name: item.name, method, url, text }];
  });
}

let latestRun = 0;

/** Reads the collections that are new or changed, one at a time, so that typing goes on. A newer call takes over. */
export async function indexRequests(documents: readonly IndexedDocument[]): Promise<void> {
  const run = ++latestRun;
  for (const document of documents) {
    const { collections } = useRequestIndexStore.getState();
    const content = document.content ?? '';
    if (collections.get(document.id)?.content === content) continue;
    await yieldToEventLoop();
    if (run !== latestRun) return;
    const indexed = { content, requests: requestsOf(document) };
    // Of the ones asked for only: another account's or a deleted one's are let go of.
    const kept = documents.flatMap(({ id }) => {
      const known = collections.get(id);
      return known ? [[id, known] as const] : [];
    });
    useRequestIndexStore.setState({
      collections: new Map([...kept, [document.id, indexed]])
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
