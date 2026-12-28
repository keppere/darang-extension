import { useCallback, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type {
  MongoSlowOperationsResult,
  SlowOperationOrder
} from '@ext/dialect-mongodb/shared/insightsOps';
import type { SlowOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import { Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import { DetailList, DetailText } from '../table/DetailList';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';
import { PopupChoice } from '../table/PopupChoice';
import { ReadingFooter } from '../table/ReadingFooter';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { countText, cutText, timeText } from '../topology/topologyParts';
import { millisText, ReadingBody } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { commandCell, identified, identityOf, sourceText, type Identified } from './operationTexts';
import { Profiler, profilerText, type SlowOperationsRead } from './Profiler';
import { operationTitle } from './serverChanges';
import { keepLatest, usePolledRead } from './usePolledRead';

const ORDERS: { value: SlowOperationOrder; label: string }[] = [
  { value: 'slowest', label: 'Slowest First' },
  { value: 'latest', label: 'Latest First' }
];

const isReadable = (result: MongoSlowOperationsResult) =>
  result.kind === 'read' && result.operations.kind === 'read';

type SlowRow = Identified<SlowOperation>;

function warningsOf({ isCollectionScan, sortsInMemory, error }: SlowOperation): string[] {
  return [
    ...(isCollectionScan ? ['Reads the whole collection'] : []),
    ...(sortsInMemory ? ['Sorts without an index'] : []),
    ...(error ? [`Ended with ${error}`] : [])
  ];
}

const countColumn = (
  name: string,
  field: 'keysExamined' | 'documentsExamined' | 'returned'
): MongoColumn<SlowRow> => ({
  name,
  isNumber: true,
  text: ({ item }) => {
    const count = item[field];
    return count === undefined ? undefined : countText(count);
  },
  sortBy: ({ item }) => item[field]
});

const COLUMNS: readonly MongoColumn<SlowRow>[] = [
  { name: 'Operation', text: ({ item }) => operationTitle(item) },
  { name: 'Command', text: ({ item }) => commandCell(item.text) },
  {
    name: 'Took',
    isNumber: true,
    text: ({ item }) => millisText(item.durationMs),
    sortBy: ({ item }) => item.durationMs
  },
  {
    name: 'When',
    text: ({ item: { atMs } }) => (atMs === undefined ? undefined : timeText(atMs)),
    sortBy: ({ item }) => item.atMs
  },
  {
    name: 'Look at this',
    text: ({ item }) => warningsOf(item).join(', ') || undefined,
    tone: () => 'warning'
  },
  { name: 'Plan', text: ({ item }) => item.planSummary },
  countColumn('Keys read', 'keysExamined'),
  countColumn('Documents read', 'documentsExamined'),
  countColumn('Returned', 'returned'),
  { name: 'Started by', text: ({ item }) => sourceText(item) }
];

export function SlowOperations({
  connectionId,
  database,
  isActive,
  refreshSecs,
  onRefreshSecs,
  switcher
}: LogsViewProps) {
  const [order, setOrder] = useState<SlowOperationOrder>('slowest');
  const [filter, setFilter] = useState('');
  const [showsProfiler, setShowsProfiler] = useState(false);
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
  const result = reading.value?.kind === 'read' ? reading.value : undefined;
  const rows = useMemo(
    () =>
      result?.operations.kind === 'read'
        ? identified(
            result.operations.value.items,
            ({ atMs, durationMs, name, namespace }) => `${atMs}/${durationMs}/${name}/${namespace}`
          )
        : [],
    [result]
  );
  const { row, open, select, close } = useOpenRow(rows, identityOf);

  const drawer = () => {
    if (showsProfiler && result) {
      return {
        title: 'Profiler',
        body: (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <Profiler
              connectionId={connectionId}
              database={database}
              isConnected={reading.isConnected}
              result={result}
              onChanged={reading.reload}
            />
          </div>
        )
      };
    }
    return row && { title: operationTitle(row.item), body: <SlowDetails operation={row.item} /> };
  };

  return (
    <>
      <ScreenBar>
        {switcher}
        <FilterBox
          label="Filter operations"
          testId="mongo-slow-filter"
          value={filter}
          onChange={setFilter}
        />
        <PopupChoice
          label="Order"
          testId="mongo-slow-order"
          value={order}
          options={ORDERS}
          onChange={setOrder}
        />
        {result && !isWhollyRefused(result) && (
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-profiler-open"
            aria-expanded={showsProfiler}
            onClick={() => {
              close();
              setShowsProfiler(!showsProfiler);
            }}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            {profilerLabel(result)}
          </Button>
        )}
      </ScreenBar>
      <WithDrawer
        drawer={drawer()}
        onClose={() => {
          setShowsProfiler(false);
          close();
        }}
      >
        <ReadingBody
          testId="mongo-slow"
          connectionId={connectionId}
          failure="The slow operations could not be read"
          reading={reading}
        >
          {answer =>
            answer.kind === 'router' ? (
              <RouterHasNoProfiler />
            ) : answer.operations.kind === 'refused' ? (
              <Notice testId="mongo-slow-refused" tone="info">
                {answer.operations.problem}
              </Notice>
            ) : (
              <MongoTable
                tableKey="mongo-slow"
                testId="mongo-slow-operations"
                rows={rows}
                rowId={identityOf}
                columns={COLUMNS}
                filter={filter}
                onOpen={next => {
                  setShowsProfiler(false);
                  open(next);
                }}
                onSelect={select}
                emptyText={
                  isOff(answer)
                    ? 'Nothing is recorded. While the profiler is off, the view “Server Log” still shows the slow operations the server noted.'
                    : 'Nothing is recorded yet.'
                }
              />
            )
          }
        </ReadingBody>
        <ReadingFooter
          testId="mongo-slow"
          text={result && footerText(result, order)}
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </WithDrawer>
    </>
  );
}

const isOff = ({ status }: SlowOperationsRead) =>
  status.kind === 'read' && status.value.level === 0;

/** One reason for all of it, which the list gives. */
const isWhollyRefused = ({ status, operations }: SlowOperationsRead) =>
  status.kind === 'refused' &&
  operations.kind === 'refused' &&
  status.problem === operations.problem;

function profilerLabel({ status }: SlowOperationsRead): string {
  if (status.kind === 'refused') return 'Profiler';
  const { level, slowMs } = status.value;
  if (level === 0) return 'Profiler: Off';
  return level === 1 ? `Profiler: ${countText(slowMs)} ms` : 'Profiler: Everything';
}

function footerText(result: SlowOperationsRead, order: SlowOperationOrder): string | undefined {
  const { status, operations } = result;
  if (operations.kind === 'refused') return undefined;
  const { items } = operations.value;
  const count =
    cutText(operations.value, order === 'latest' ? 'latest' : 'slowest') ??
    `${countText(items.length)} ${items.length === 1 ? 'operation' : 'operations'}`;
  const from = isOff(result) && items.length > 0 ? ', from when the profiler was on' : '';
  return [`${count}${from}.`, status.kind === 'read' && profilerText(status.value)]
    .filter(Boolean)
    .join(' ');
}

function RouterHasNoProfiler() {
  return (
    <p data-testid="mongo-slow-router" className="text-text-secondary m-0 max-w-2xl p-3 text-xs">
      This connection goes to a router of a sharded cluster, and a router has no profiler. Each
      member of a shard has its own: connect to one of them to see what was slow there. The view
      “Server Log” has the slow operations that the router itself noted.
    </p>
  );
}

function SlowDetails({ operation }: { readonly operation: SlowOperation }) {
  const { text, atMs, durationMs, planSummary, user, application, client } = operation;
  return (
    <div data-testid="mongo-slow-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailList
        details={[
          { label: 'Took', value: millisText(durationMs) },
          { label: 'When', value: atMs !== undefined && timeText(atMs) },
          ...warningsOf(operation).map(warning => ({ label: 'Look at this', value: warning })),
          { label: 'Plan', value: planSummary },
          { label: 'Read → returned', value: workText(operation) },
          { label: 'User', value: user },
          { label: 'Program', value: application },
          { label: 'Client', value: client }
        ]}
      />
      {text !== '{}' && <DetailText label="Command" text={text} />}
    </div>
  );
}

function workText({
  keysExamined,
  documentsExamined,
  returned
}: SlowOperation): string | undefined {
  if (keysExamined === undefined && documentsExamined === undefined) return undefined;
  const read = `${countText(keysExamined ?? 0)} keys, ${countText(documentsExamined ?? 0)} documents`;
  return returned === undefined ? read : `${read} → ${countText(returned)}`;
}
