// ──────────────────────────────────────────────
// The Insights tab of a database: the state of the server that answers, the sizes of the database and the use of its indexes.
//
// The state of the server is cheap to read and is read again and again. Sizes and indexes take one command for each
// collection, so they are read when the tab opens and on request.
// ──────────────────────────────────────────────

import { useCallback, useMemo, useState } from 'react';
import { Network, ScrollText } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button } from '@host/renderer/ui';
import {
  addSample,
  type MongoDatabaseInsights,
  type ServerHistory
} from '@ext/dialect-mongodb/shared/insightsOps';
import { callMongo } from '../mongo.api';
import { ReadingFooter } from '../table/ReadingFooter';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { openTopologyTab } from '../topology/topologyTabKind';
import { DatabaseRowDetails } from './DatabaseRowDetails';
import { databaseRowId, databaseRows, type DatabaseRow } from './databaseRows';
import { DatabaseSections } from './DatabaseSections';
import { ReadingBody } from './insightsParts';
import { MONGO_INSIGHTS_TAB_KIND, MONGO_LOGS_TAB_KIND, openServerTab } from './insightsTabKinds';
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

  const { value } = sizes;
  const rows = useMemo(() => {
    if (!value) return [];
    const { collections, indexes } = databaseRows(value);
    return [...collections, ...indexes];
  }, [value]);
  const [filter, setFilter] = useState('');
  const { row, open, select, close } = useOpenRow<DatabaseRow>(rows, databaseRowId);

  return (
    <div data-testid="mongo-insights-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <ScreenBar>
        <FilterBox
          label="Filter collections and indexes"
          testId="mongo-insights-filter"
          value={filter}
          onChange={setFilter}
        />
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-insights-logs"
          onClick={() => openServerTab(MONGO_LOGS_TAB_KIND, connectionId, database)}
        >
          <ScrollText size={13} aria-hidden="true" />
          Logs & Queries
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-insights-topology"
          onClick={() => openTopologyTab(connectionId, database)}
        >
          <Network size={13} aria-hidden="true" />
          Topology
        </Button>
      </ScreenBar>
      <WithDrawer
        drawer={
          row && {
            title: row.kind === 'collection' ? row.collection : row.name,
            body: <DatabaseRowDetails row={row} />
          }
        }
        onClose={close}
      >
        <ReadingBody
          testId="mongo-insights"
          connectionId={connectionId}
          failure="The state of the server could not be read"
          reading={server}
        >
          {history => (
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-3">
              <ServerSection history={history} />
              <DatabaseSections
                database={database}
                reading={sizes}
                filter={filter}
                onOpen={open}
                onSelect={select}
              />
            </div>
          )}
        </ReadingBody>
        <ReadingFooter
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
      </WithDrawer>
    </div>
  );
}
