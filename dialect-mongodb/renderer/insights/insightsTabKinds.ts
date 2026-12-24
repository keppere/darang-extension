// ──────────────────────────────────────────────
// insightsTabKinds.ts: the Insights tab and the Logs & Queries tab, one of each for a database of a connection.
//
// A saved tab holds names and settings only, never an operation, a filter or a line of the log.
// ──────────────────────────────────────────────

import { lazy } from 'react';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';

export type LogsView = 'running' | 'slow' | 'log';

export interface MongoInsightsTabPayload {
  readonly connectionId: string;
  readonly database: string;
  /** Seconds between two automatic reads, 0 for none; absent until the user chose. */
  readonly refreshSecs?: number;
}

export interface MongoLogsTabPayload {
  readonly connectionId: string;
  readonly database: string;
  readonly view?: LogsView;
  readonly refreshSecs?: { readonly [View in LogsView]?: number };
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-insights': MongoInsightsTabPayload;
    'mongo-logs': MongoLogsTabPayload;
  }
}

export const MONGO_INSIGHTS_TAB_KIND = 'mongo-insights' as const;
export const MONGO_LOGS_TAB_KIND = 'mongo-logs' as const;

const TITLES = {
  [MONGO_INSIGHTS_TAB_KIND]: 'Insights',
  [MONGO_LOGS_TAB_KIND]: 'Logs & Queries'
} as const;

/** Opens the tab, or focuses the one this database has. */
export function openServerTab(
  kind: keyof typeof TITLES,
  connectionId: string,
  database: string
): string {
  const existing = listTabs(kind).find(
    ({ payload }) => payload.connectionId === connectionId && payload.database === database
  );
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const payload = { connectionId, database };
  return openTab(kind, payload, { title: `${TITLES[kind]}: ${database}`, ...payload });
}

export const LazyMongoInsightsTab = lazy(() =>
  import('./MongoInsightsTab').then(module => ({ default: module.MongoInsightsTab }))
);
export const LazyMongoLogsTab = lazy(() =>
  import('./MongoLogsTab').then(module => ({ default: module.MongoLogsTab }))
);
