// ──────────────────────────────────────────────
// The Insights tab of a database: the state of the server that answers, the sizes of the database and the use of its indexes.
//
// The state of the server is cheap to read and is read again and again. Sizes and indexes take one command for each
// collection, so they are read when the tab opens and on request.
// ──────────────────────────────────────────────

import { useCallback } from 'react';
import { Activity, Network } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button } from '@host/renderer/ui';
import {
  addSample,
  type MongoDatabaseInsights,
  type ServerHistory
} from '@ext/dialect-mongodb/shared/insightsOps';
import { callMongo } from '../mongo.api';
import { openTopologyTab } from '../topology/topologyTabKind';
import { DatabaseSections } from './DatabaseSections';
import { ReadingBody, RefreshControls, Toolbar } from './insightsParts';
import { MONGO_INSIGHTS_TAB_KIND } from './insightsTabKinds';
import { ServerSection } from './ServerSection';
import { keepLatest, usePolledRead } from './usePolledRead';

const DEFAULT_REFRESH_SECS = 5;

const isServerReadable = ({ problem }: ServerHistory) => problem === undefined;
const isDatabaseReadable = ({ totals }: MongoDatabaseInsights) => totals.kind === 'read';

export function MongoInsightsTab({
  tabId,
  isActive,
  payload: { connectionId, database, refreshSecs = DEFAULT_REFRESH_SECS }
}: TabViewProps<'mongo-insights'>) {
  const readServer = useCallback(
    (signal: AbortSignal) => callMongo(connectionId, 'mongo.serverStatus', {}, { signal }),
    [connectionId]
  );
  const readDatabase = useCallback(
    (signal: AbortSignal) =>
      callMongo(connectionId, 'mongo.databaseInsights', { database }, { signal }),
    [connectionId, database]
  );
  const server = usePolledRead({
    connectionId,
    isActive,
    refreshSecs,
    read: readServer,
    merge: addSample,
    isWorthPolling: isServerReadable
  });
  const sizes = usePolledRead({
    connectionId,
    isActive,
    refreshSecs: 0,
    read: readDatabase,
    merge: keepLatest,
    isWorthPolling: isDatabaseReadable
  });

  return (
    <div data-testid="mongo-insights-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <Toolbar>
        <Activity size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2 className="text-text-primary m-0 min-w-0 truncate text-sm font-semibold">
          Insights: {database}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          data-testid="mongo-insights-topology"
          onClick={() => openTopologyTab(connectionId, database)}
        >
          <Network size={13} aria-hidden="true" />
          Topology
        </Button>
        <RefreshControls
          testId="mongo-insights"
          reading={server}
          refreshSecs={refreshSecs}
          onRefreshSecs={seconds =>
            updateTabPayload(tabId, MONGO_INSIGHTS_TAB_KIND, previous => ({
              ...previous,
              refreshSecs: seconds
            }))
          }
          onReload={() => {
            server.reload();
            sizes.reload();
          }}
        />
      </Toolbar>
      <ReadingBody
        testId="mongo-insights"
        connectionId={connectionId}
        failure="The state of the server could not be read"
        reading={server}
      >
        {history => (
          <div className="flex flex-col gap-6">
            <ServerSection history={history} />
            <DatabaseSections database={database} reading={sizes} />
          </div>
        )}
      </ReadingBody>
    </div>
  );
}
