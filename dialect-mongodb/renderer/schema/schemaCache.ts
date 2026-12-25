// ──────────────────────────────────────────────
// schemaCache.ts: the analysed schema of each collection, kept until a refresh. In memory only: its examples are data.
// ──────────────────────────────────────────────

import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import type { MongoCollectionRef } from '../collectionTabs';

const MAX_SCHEMAS = 100;

interface Entry {
  readonly ref: MongoCollectionRef;
  readonly analysis: MongoSchemaAnalysis;
}

/** The oldest first. */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

const keyOf = ({ connectionId, database, collection }: MongoCollectionRef) =>
  JSON.stringify([connectionId, database, collection]);

const changed = () => listeners.forEach(listener => listener());

export function subscribeSchemas(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function cachedSchema(ref: MongoCollectionRef): MongoSchemaAnalysis | undefined {
  return entries.get(keyOf(ref))?.analysis;
}

export function rememberSchema(ref: MongoCollectionRef, analysis: MongoSchemaAnalysis): void {
  const key = keyOf(ref);
  // A small analysis that ends late says less than the full one already there.
  if (analysis.budget === 'small' && entries.get(key)?.analysis.budget === 'full') return;
  entries.delete(key);
  entries.set(key, { ref, analysis });
  for (const oldest of entries.keys()) {
    if (entries.size <= MAX_SCHEMAS) break;
    entries.delete(oldest);
  }
  changed();
}

/** Forgets one collection, a whole database, or everything of a connection. */
export function forgetSchemas(scope: {
  readonly connectionId: string;
  readonly database?: string;
  readonly collection?: string;
}): void {
  const { connectionId, database, collection } = scope;
  let hasForgotten = false;
  for (const [key, { ref }] of entries) {
    if (
      ref.connectionId === connectionId &&
      (database === undefined || ref.database === database) &&
      (collection === undefined || ref.collection === collection)
    ) {
      entries.delete(key);
      hasForgotten = true;
    }
  }
  if (hasForgotten) changed();
}
