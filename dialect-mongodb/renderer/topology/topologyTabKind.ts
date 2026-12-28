// ──────────────────────────────────────────────
// topologyTabKind.ts: the Topology tab, one for each connection, whichever database it was opened from.
// ──────────────────────────────────────────────

import { lazy } from 'react';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';

export interface MongoTopologyTabPayload {
  readonly connectionId: string;
  /** The database it was opened from, which its Insights are of. */
  readonly database?: string;
  /** Seconds between two automatic reads; absent when it is only read on request. */
  readonly refreshSecs?: number;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-topology': MongoTopologyTabPayload;
  }
}

export const MONGO_TOPOLOGY_TAB_KIND = 'mongo-topology' as const;

/** Opens the tab, or focuses the one this connection has. */
export function openTopologyTab(connectionId: string, database: string): string {
  const existing = listTabs(MONGO_TOPOLOGY_TAB_KIND).find(
    ({ payload }) => payload.connectionId === connectionId
  );
  if (existing) {
    focusTab(existing.tabId);
    return existing.tabId;
  }
  return openTab(
    MONGO_TOPOLOGY_TAB_KIND,
    { connectionId, database },
    { title: 'Topology', connectionId, database }
  );
}

export const LazyMongoTopologyTab = lazy(() =>
  import('./MongoTopologyTab').then(module => ({ default: module.MongoTopologyTab }))
);
