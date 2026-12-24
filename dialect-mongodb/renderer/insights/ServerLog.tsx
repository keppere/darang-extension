import { useCallback, useState } from 'react';
import { SegmentedControl, Toggle } from '@host/renderer/ui';
import type {
  LogSeverity,
  MongoServerLogResult,
  ServerLogLine,
  ServerLogName
} from '@ext/dialect-mongodb/shared/insightsOps';
import { callMongo } from '../mongo.api';
import {
  CELL_CLASS,
  countText,
  cutText,
  DataTable,
  Problem,
  ROW_CLASS,
  StateLabel,
  timeText,
  UNKNOWN,
  type StateTone
} from '../topology/topologyParts';
import { CommandText, ReadingBody, RefreshControls, Toolbar } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { keepLatest, usePolledRead } from './usePolledRead';

const LOGS: { value: ServerLogName; label: string }[] = [
  { value: 'global', label: 'Latest' },
  { value: 'startupWarnings', label: 'Startup warnings' }
];

const SEVERITIES: Readonly<Record<LogSeverity, readonly [StateTone, string]>> = {
  fatal: ['bad', 'Fatal'],
  error: ['bad', 'Error'],
  warning: ['attention', 'Warning'],
  info: ['unknown', 'Info'],
  debug: ['unknown', 'Debug']
};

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

  return (
    <>
      <Toolbar>
        {switcher}
        <SegmentedControl size="sm" ariaLabel="Log" value={log} options={LOGS} onChange={setLog} />
        <Toggle
          label="Only problems"
          data-testid="mongo-log-problems"
          checked={onlyProblems}
          onChange={event => setOnlyProblems(event.target.checked)}
        />
        <RefreshControls
          testId="mongo-log"
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </Toolbar>
      <ReadingBody
        testId="mongo-log"
        connectionId={connectionId}
        failure="The log could not be read"
        reading={reading}
      >
        {result => <Lines result={result} />}
      </ReadingBody>
    </>
  );
}

function Lines({ result: { lines, member, isRouter } }: { readonly result: MongoServerLogResult }) {
  if (lines.kind === 'refused') return <Problem>{lines.problem}</Problem>;
  const { items } = lines.value;
  const whose = member
    ? `the log of ${member}`
    : isRouter
      ? "this router's log"
      : "the server's log";
  const count = cutText(lines.value, 'latest') ?? `${countText(items.length)} lines`;
  return (
    <div className="flex flex-col gap-2">
      <p data-testid="mongo-log-summary" className="text-text-secondary m-0 text-xs">
        {items.length === 0
          ? `There are no such lines in ${whose}.`
          : `${count} in ${whose}, the latest first. The server gives its last 1,024 lines. Passwords in commands and addresses are left out.`}
      </p>
      {items.length > 0 && (
        <DataTable headings={['When', 'Level', 'Part', 'Message']}>
          {items.map((line, index) => (
            // Lines have no id, and two can be equal.
            <LineRow key={index} line={line} />
          ))}
        </DataTable>
      )}
    </div>
  );
}

function LineRow({
  line: { atMs, severity, component, message, details }
}: {
  readonly line: ServerLogLine;
}) {
  const [tone, label] = SEVERITIES[severity];
  return (
    <tr className={ROW_CLASS} data-testid="mongo-log-line">
      <td className={`${CELL_CLASS} whitespace-nowrap tabular-nums`}>
        {atMs === undefined ? UNKNOWN : timeText(atMs)}
      </td>
      <td className={CELL_CLASS}>
        <StateLabel tone={tone}>{label}</StateLabel>
      </td>
      <td className={`${CELL_CLASS} font-mono`}>{component ?? UNKNOWN}</td>
      <td className={`${CELL_CLASS} w-full`}>
        <div className="flex flex-col gap-0.5">
          <span className="text-text-primary wrap-anywhere">{message}</span>
          {details && <CommandText text={details} />}
        </div>
      </td>
    </tr>
  );
}
