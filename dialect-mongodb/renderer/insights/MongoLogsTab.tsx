// ──────────────────────────────────────────────
// The Logs & Queries tab of a database: what the server runs now, what was slow, and what it writes in its log.
//
// Only the view that is open reads anything. The tab keeps its settings, never what it read.
// ──────────────────────────────────────────────

import type { ReactNode } from 'react';
import { ScrollText } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { SegmentedControl } from '@host/renderer/ui';
import { MONGO_LOGS_TAB_KIND, type LogsView } from './insightsTabKinds';
import { RunningOperations } from './RunningOperations';
import { ServerLog } from './ServerLog';
import { SlowOperations } from './SlowOperations';

const VIEWS: { value: LogsView; label: string }[] = [
  { value: 'running', label: 'Running now' },
  { value: 'slow', label: 'Slow operations' },
  { value: 'log', label: 'Server log' }
];

/** The profiler and the log are read by hand: each read of them can be recorded there too. */
const DEFAULT_REFRESH_SECS: Readonly<Record<LogsView, number>> = { running: 5, slow: 0, log: 0 };

const VIEW_COMPONENTS = { running: RunningOperations, slow: SlowOperations, log: ServerLog };

export interface LogsViewProps {
  readonly connectionId: string;
  readonly database: string;
  readonly isActive: boolean;
  readonly refreshSecs: number;
  readonly onRefreshSecs: (seconds: number) => void;
  /** The choice of the view, which each view puts at the start of its toolbar. */
  readonly switcher: ReactNode;
}

export function MongoLogsTab({
  tabId,
  isActive,
  payload: { connectionId, database, view = 'running', refreshSecs = {} }
}: TabViewProps<'mongo-logs'>) {
  const View = VIEW_COMPONENTS[view];
  return (
    <div data-testid="mongo-logs-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <View
        connectionId={connectionId}
        database={database}
        isActive={isActive}
        refreshSecs={refreshSecs[view] ?? DEFAULT_REFRESH_SECS[view]}
        onRefreshSecs={seconds =>
          updateTabPayload(tabId, MONGO_LOGS_TAB_KIND, previous => ({
            ...previous,
            refreshSecs: { ...previous.refreshSecs, [view]: seconds }
          }))
        }
        switcher={
          <>
            <ScrollText size={14} className="text-accent shrink-0" aria-hidden="true" />
            <SegmentedControl
              size="sm"
              ariaLabel="View"
              value={view}
              options={VIEWS}
              onChange={next =>
                updateTabPayload(tabId, MONGO_LOGS_TAB_KIND, previous => ({
                  ...previous,
                  view: next
                }))
              }
            />
          </>
        }
      />
    </div>
  );
}
