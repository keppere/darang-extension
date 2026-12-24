import { queryPaths, type QueryPath } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoCollectionRef } from '../collectionTabs';
import { cachedSchema, rememberSchema } from './schemaCache';

/** The fields a query on this collection can name: from its last analysis, else from a first few documents. */
export async function queryPathsOf(ref: MongoCollectionRef): Promise<readonly QueryPath[]> {
  const cached = cachedSchema(ref);
  if (cached) return queryPaths(cached.schema);
  const { connectionId, database, collection } = ref;
  const request = { database, collection, budget: 'small' } as const;
  // Loaded when it is needed: the editor's half of the pack also loads where there is no window to call from.
  const { callMongo } = await import('../mongo.api');
  const analysis = await callMongo(connectionId, 'mongo.analyseSchema', request);
  // An empty collection gets its fields with its first documents.
  if (analysis.schema.documentCount > 0) rememberSchema(ref, analysis);
  return queryPaths(analysis.schema);
}
