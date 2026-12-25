import { useCallback, useState } from 'react';
import { Button, Input, SegmentedControl } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/dialogs';
import type {
  MongoSlowOperationsResult,
  ProfilerStatus,
  SlowOperationOrder
} from '@ext/dialect-mongodb/shared/insightsOps';
import type { SlowOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import {
  CELL_CLASS,
  countText,
  cutText,
  DataTable,
  LongName,
  percentText,
  Problem,
  ROW_CLASS,
  Section,
  StateLabel,
  timeText,
  UNKNOWN
} from '../topology/topologyParts';
import { CommandText, millisText, ReadingBody, RefreshControls, Toolbar } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { operationTitle, profilerQuestion, readThreshold, thresholdNote } from './serverChanges';
import { keepLatest, usePolledRead } from './usePolledRead';

const ORDERS: { value: SlowOperationOrder; label: string }[] = [
  { value: 'slowest', label: 'Slowest first' },
  { value: 'latest', label: 'Latest first' }
];

type ReadResult = Extract<MongoSlowOperationsResult, { kind: 'read' }>;

const isReadable = (result: MongoSlowOperationsResult) =>
  result.kind === 'read' && result.operations.kind === 'read';

export function SlowOperations({
  connectionId,
  database,
  isActive,
  refreshSecs,
  onRefreshSecs,
  switcher
}: LogsViewProps) {
  const [order, setOrder] = useState<SlowOperationOrder>('slowest');
  const read = useCallback(
    (signal: AbortSignal) =>
      callMongo(connectionId, 'mongo.slowOperations', { database, order }, { signal }),
    [connectionId, database, order]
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
        <SegmentedControl
          size="sm"
          ariaLabel="Order"
          value={order}
          options={ORDERS}
          onChange={setOrder}
        />
        <RefreshControls
          testId="mongo-slow"
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </Toolbar>
      <ReadingBody
        testId="mongo-slow"
        connectionId={connectionId}
        failure="The slow operations could not be read"
        reading={reading}
      >
        {result =>
          result.kind === 'router' ? (
            <RouterHasNoProfiler />
          ) : (
            <div className="flex flex-col gap-6">
              <Profiler
                connectionId={connectionId}
                database={database}
                isConnected={reading.isConnected}
                result={result}
                onChanged={reading.reload}
              />
              <Recorded result={result} order={order} />
            </div>
          )
        }
      </ReadingBody>
    </>
  );
}

function RouterHasNoProfiler() {
  return (
    <p data-testid="mongo-slow-router" className="text-text-secondary m-0 max-w-2xl text-sm">
      This connection goes to a router of a sharded cluster, and a router has no profiler. Each
      member of a shard has its own: connect to one of them to see what was slow there. The view
      “Server log” has the slow operations that the router itself noted.
    </p>
  );
}

function stateText({ level, slowMs }: ProfilerStatus): string {
  if (level === 2) return 'The profiler records every operation of this database.';
  if (level === 1) return `The profiler records operations of ${slowMs} ms or longer.`;
  return 'The profiler is off for this database, so MongoDB records no slow operations here.';
}

function Profiler({
  connectionId,
  database,
  isConnected,
  result: { status, member, changeRefusal },
  onChanged
}: {
  readonly connectionId: string;
  readonly database: string;
  readonly isConnected: boolean;
  readonly result: ReadResult;
  readonly onChanged: () => void;
}) {
  // Here, since a changed threshold starts the settings again.
  const [note, setNote] = useState<string>();
  if (status.kind === 'refused') {
    return <Section testId="mongo-profiler" title="Profiler" problem={status.problem} />;
  }
  const { level, sampleRate, hasFilter } = status.value;
  return (
    <Section
      testId="mongo-profiler"
      title="Profiler"
      note={member && <span className="font-mono">{member}</span>}
    >
      <StateLabel tone={level === 0 ? 'unknown' : 'good'}>{stateText(status.value)}</StateLabel>
      {level > 0 && sampleRate < 1 && (
        <p className="text-text-secondary m-0 text-xs">
          It records {percentText(sampleRate)} of them, picked at random.
        </p>
      )}
      {hasFilter && (
        <p className="text-text-secondary m-0 text-xs">
          Someone set a filter that decides what is recorded, so the threshold has no effect.
        </p>
      )}
      {changeRefusal ? (
        <Problem>{changeRefusal} The profiler cannot be set from here.</Problem>
      ) : (
        <ProfilerSettings
          // Another threshold on the server is a new start for the input.
          key={status.value.slowMs}
          connectionId={connectionId}
          database={database}
          isConnected={isConnected}
          status={status.value}
          member={member}
          onChanged={changed => {
            setNote(changed);
            onChanged();
          }}
        />
      )}
      {level === 0 && note && (
        <p
          role="status"
          data-testid="mongo-profiler-note"
          className="text-text-secondary m-0 text-xs"
        >
          {note}
        </p>
      )}
    </Section>
  );
}

function ProfilerSettings({
  connectionId,
  database,
  isConnected,
  status: { level, slowMs: currentMs },
  member,
  onChanged
}: {
  readonly connectionId: string;
  readonly database: string;
  readonly isConnected: boolean;
  readonly status: ProfilerStatus;
  readonly member: string | undefined;
  /** With what there is to say about it. */
  readonly onChanged: (note: string | undefined) => void;
}) {
  const [text, setText] = useState(String(currentMs));
  const [error, setError] = useState<string>();
  const [isSetting, setIsSetting] = useState(false);

  const set = async (slowMs: number | undefined) => {
    setIsSetting(true);
    setError(undefined);
    try {
      const set = await callMongo(connectionId, 'mongo.setProfiling', { database, slowMs });
      onChanged(slowMs === undefined ? thresholdNote(set) : undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsSetting(false);
    }
  };
  const turnOn = async () => {
    const threshold = readThreshold(text);
    if ('problem' in threshold) return setError(threshold.problem);
    setError(undefined);
    const { slowMs } = threshold;
    const isConfirmed = await hostDialogs.confirm({
      title: level === 0 ? 'Turn On the Profiler' : 'Change the Profiler',
      message: profilerQuestion({ database, slowMs }, member),
      confirmText: level === 0 ? 'Turn On' : 'Change',
      isDangerous: true
    });
    if (isConfirmed) await set(slowMs);
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-secondary text-xs">Record from</span>
        <div className="w-24">
          <Input
            size="sm"
            inputMode="numeric"
            aria-label="Threshold in milliseconds"
            data-testid="mongo-profiler-threshold"
            value={text}
            onChange={event => setText(event.target.value)}
          />
        </div>
        <span className="text-text-secondary text-xs">ms</span>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-profiler-on"
          disabled={!isConnected || isSetting}
          onClick={() => void turnOn()}
        >
          {level === 0 ? 'Turn on…' : 'Change…'}
        </Button>
        {level > 0 && (
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-profiler-off"
            disabled={!isConnected || isSetting}
            onClick={() => void set(undefined)}
          >
            Turn off
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" data-testid="mongo-profiler-error" className="text-error m-0 text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function Recorded({
  result: { status, operations },
  order
}: {
  readonly result: ReadResult;
  readonly order: SlowOperationOrder;
}) {
  if (operations.kind === 'refused') {
    // Both parts need the same role: once is enough.
    if (status.kind === 'refused') return null;
    return (
      <Section testId="mongo-slow-list" title="Recorded operations" problem={operations.problem} />
    );
  }
  const { items } = operations.value;
  const isOff = status.kind === 'read' && status.value.level === 0;
  if (items.length === 0) {
    return (
      <Section testId="mongo-slow-list" title="Recorded operations">
        <p className="text-text-secondary m-0 text-xs">
          {isOff
            ? 'There are none. While the profiler is off, the view “Server log” still shows the slow ones the server noted.'
            : 'There are none yet.'}
        </p>
      </Section>
    );
  }
  return (
    <Section
      testId="mongo-slow-list"
      title="Recorded operations"
      note={
        cutText(operations.value, order === 'latest' ? 'latest' : 'slowest') ??
        `${countText(items.length)}${isOff ? ', from when the profiler was on' : ''}`
      }
    >
      <DataTable headings={['Operation', 'Took', 'Plan', 'Read → returned', 'Started by']}>
        {items.map((operation, index) => (
          // Records have no id, and two can be equal.
          <SlowRow key={index} operation={operation} />
        ))}
      </DataTable>
    </Section>
  );
}

function SlowRow({ operation }: { readonly operation: SlowOperation }) {
  const { text, atMs, durationMs, planSummary, isCollectionScan, sortsInMemory, error } = operation;
  const source = [operation.user, operation.application, operation.client].filter(
    value => value !== undefined
  );
  return (
    <tr className={ROW_CLASS} data-testid="mongo-slow-operation">
      <td className={`${CELL_CLASS} min-w-72`}>
        <div className="flex flex-col gap-0.5">
          <span className="text-text-primary font-medium wrap-anywhere">
            {operationTitle(operation)}
          </span>
          {text !== '{}' && <CommandText text={text} />}
          {error && <StateLabel tone="bad">Ended with {error}</StateLabel>}
        </div>
      </td>
      <td className={`${CELL_CLASS} whitespace-nowrap tabular-nums`}>
        <div className="flex flex-col gap-0.5">
          <span className="text-text-primary">{millisText(durationMs)}</span>
          {atMs !== undefined && <span className="text-text-secondary">{timeText(atMs)}</span>}
        </div>
      </td>
      <td className={CELL_CLASS}>
        <div className="flex flex-col gap-0.5">
          {planSummary ? <LongName>{planSummary}</LongName> : UNKNOWN}
          {isCollectionScan && <StateLabel tone="attention">Reads the whole collection</StateLabel>}
          {sortsInMemory && <StateLabel tone="attention">Sorts without an index</StateLabel>}
        </div>
      </td>
      <td className={`${CELL_CLASS} whitespace-nowrap tabular-nums`}>{workText(operation)}</td>
      <td className={CELL_CLASS}>
        <div className="flex flex-col gap-0.5">
          {source.length === 0
            ? UNKNOWN
            : source.map(value => <LongName key={value}>{value}</LongName>)}
        </div>
      </td>
    </tr>
  );
}

function workText({ keysExamined, documentsExamined, returned }: SlowOperation): string {
  if (keysExamined === undefined && documentsExamined === undefined) return UNKNOWN;
  const read = `${countText(keysExamined ?? 0)} keys, ${countText(documentsExamined ?? 0)} documents`;
  return returned === undefined ? read : `${read} → ${countText(returned)}`;
}
