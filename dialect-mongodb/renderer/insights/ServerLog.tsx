import { useCallback, useMemo, useState } from 'react';
import { Toggle } from '@host/renderer/ui';
import type {
  LogSeverity,
  MongoServerLogResult,
  ServerLogLine,
  ServerLogName
} from '@ext/dialect-mongodb/shared/insightsOps';
import { Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import { DetailList, DetailText } from '../table/DetailList';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn, Tone } from '../table/mongoTableRows';
import { PopupChoice } from '../table/PopupChoice';
import { ReadingFooter } from '../table/ReadingFooter';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { countText, cutText, timeText } from '../topology/topologyParts';
import { ReadingBody } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { commandCell, identified, identityOf, type Identified } from './operationTexts';
import { keepLatest, usePolledRead } from './usePolledRead';

const LOGS: { value: ServerLogName; label: string }[] = [
  { value: 'global', label: 'Latest' },
  { value: 'startupWarnings', label: 'Startup Warnings' }
];

const SEVERITIES: Readonly<Record<LogSeverity, string>> = {
  fatal: 'Fatal',
  error: 'Error',
  warning: 'Warning',
  info: 'Info',
  debug: 'Debug'
};
const TONES: Readonly<Record<string, Tone>> = {
  Fatal: 'error',
  Error: 'error',
  Warning: 'warning'
};

const COLUMNS: readonly MongoColumn<Identified<ServerLogLine>>[] = [
  {
    name: 'When',
    text: ({ item: { atMs } }) => (atMs === undefined ? undefined : timeText(atMs)),
    sortBy: ({ item }) => item.atMs
  },
  {
    name: 'Level',
    text: ({ item }) => SEVERITIES[item.severity],
    tone: level => TONES[level] ?? 'muted'
  },
  { name: 'Part', text: ({ item }) => item.component },
  { name: 'Message', text: ({ item }) => item.message },
  { name: 'Details', text: ({ item }) => commandCell(item.details) }
];

const isReadable = ({ lines }: MongoServerLogResult) => lines.kind === 'read';

export function ServerLog({
  connectionId,
  isActive,
  refreshSecs,
  onRefreshSecs,
  switcher
}: LogsViewProps) {
  const [log, setLog] = useState<ServerLogName>('global');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [filter, setFilter] = useState('');
  const read = useCallback(
    (signal: AbortSignal) =>
      callMongo(connectionId, 'mongo.serverLog', { log, onlyProblems }, { signal }),
    [connectionId, log, onlyProblems]
  );
  const reading = usePolledRead({
    connectionId,
    isActive,
    refreshSecs,
    read,
    merge: keepLatest,
    isWorthPolling: isReadable
  });
  const { value } = reading;
  const rows = useMemo(
    () =>
      value?.lines.kind === 'read'
        ? identified(
            value.lines.value.items,
            ({ atMs, component, message }) => `${atMs}/${component}/${message}`
          )
        : [],
    [value]
  );
  const { row, open, select, close } = useOpenRow(rows, identityOf);

  return (
    <>
      <ScreenBar>
        {switcher}
        <FilterBox
          label="Filter lines"
          testId="mongo-log-filter"
          value={filter}
          onChange={setFilter}
        />
        <PopupChoice
          label="Log"
          testId="mongo-log-name"
          value={log}
          options={LOGS}
          onChange={setLog}
        />
        <Toggle
          label="Only problems"
          data-testid="mongo-log-problems"
          checked={onlyProblems}
          onChange={event => setOnlyProblems(event.target.checked)}
        />
      </ScreenBar>
      <WithDrawer
        drawer={row && { title: row.item.message, body: <LineDetails line={row.item} /> }}
        onClose={close}
      >
        <ReadingBody
          testId="mongo-log"
          connectionId={connectionId}
          failure="The log could not be read"
          reading={reading}
        >
          {({ lines }) =>
            lines.kind === 'refused' ? (
              <Notice testId="mongo-log-refused" tone="info">
                {lines.problem}
              </Notice>
            ) : (
              <MongoTable
                tableKey="mongo-log"
                testId="mongo-log-lines"
                rows={rows}
                rowId={identityOf}
                columns={COLUMNS}
                filter={filter}
                onOpen={open}
                onSelect={select}
                emptyText="There are no such lines in the log."
              />
            )
          }
        </ReadingBody>
        <ReadingFooter
          testId="mongo-log"
          text={value && footerText(value)}
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </WithDrawer>
    </>
  );
}

function footerText({ lines, member, isRouter }: MongoServerLogResult): string | undefined {
  if (lines.kind === 'refused') return undefined;
  const { items } = lines.value;
  const whose = member
    ? `the log of ${member}`
    : isRouter
      ? "this router's log"
      : "the server's log";
  const count =
    cutText(lines.value, 'latest') ??
    `${countText(items.length)} ${items.length === 1 ? 'line' : 'lines'}`;
  return `${count} in ${whose}. The server gives its last 1,024 lines. Passwords in commands and addresses are left out.`;
}

function LineDetails({
  line: { atMs, severity, component, message, details }
}: {
  readonly line: ServerLogLine;
}) {
  return (
    <div data-testid="mongo-log-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailList
        details={[
          { label: 'When', value: atMs === undefined ? 'Not known' : timeText(atMs) },
          { label: 'Level', value: SEVERITIES[severity] },
          { label: 'Part', value: component },
          { label: 'Message', value: message }
        ]}
      />
      {details && <DetailText label="Details" text={details} />}
    </div>
  );
}
