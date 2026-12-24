// ──────────────────────────────────────────────
// explainTabKind.ts: the Explain tab, one for each collection. Explaining another query on it takes the place of the last.
// ──────────────────────────────────────────────

import { lazy } from 'react';
import { focusTab, listTabs, openTab, updateTabPayload } from '@host/renderer/tabs';
import type { MongoExplainedQuery } from '@ext/dialect-mongodb/shared/explainOps';

export interface MongoExplainTabPayload {
  readonly connectionId: string;
  readonly database: string;
  /** Absent for a pipeline on the database. */
  readonly collection?: string;
  readonly query: MongoExplainedQuery;
  /** A new one for each time somebody asks, also for the same query: the plan may have changed. */
  readonly askId: number;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-explain': MongoExplainTabPayload;
  }
}

export const MONGO_EXPLAIN_TAB_KIND = 'mongo-explain' as const;

export const explainTabTitle = (name: string) => `Explain: ${name}`;

let lastAskId = 0;

/** Shows how the server would run a query. Nothing runs until the user asks for it in the tab. */
export function openExplainTab(
  { connectionId, database }: Pick<MongoExplainTabPayload, 'connectionId' | 'database'>,
  query: MongoExplainedQuery
): string {
  const { collection } = query;
  const payload = { connectionId, database, collection, query, askId: ++lastAskId };
  const existing = listTabs(MONGO_EXPLAIN_TAB_KIND).find(
    ({ payload: open }) =>
      open.connectionId === connectionId &&
      open.database === database &&
      open.collection === collection
  );
  if (existing) {
    updateTabPayload(existing.tabId, MONGO_EXPLAIN_TAB_KIND, () => payload);
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const title = explainTabTitle(collection ?? database);
  return openTab(MONGO_EXPLAIN_TAB_KIND, payload, { title, connectionId, database });
}

export const LazyMongoExplainTab = lazy(() =>
  import('./MongoExplainTab').then(module => ({ default: module.MongoExplainTab }))
);
