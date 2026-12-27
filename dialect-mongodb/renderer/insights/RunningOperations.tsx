import { useCallback, useMemo, useState } from 'react';
import { Square } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, Toggle } from '@host/renderer/ui';
import type { MongoOperationsResult } from '@ext/dialect-mongodb/shared/insightsOps';
import { isBackground, type ServerOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import { errorMessage } from '@shared/utils/errors';
import { Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import { DetailActions, DetailList, DetailText } from '../table/DetailList';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn, Tone } from '../table/mongoTableRows';
import { ReadingFooter } from '../table/ReadingFooter';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { countText, cutText } from '../topology/topologyParts';
import { millisText, ReadingBody } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { commandCell, sourceText } from './operationTexts';
import { operationTitle, stopQuestion } from './serverChanges';
import { keepLatest, usePolledRead } from './usePolledRead';

const isReadable = ({ operations }: MongoOperationsResult) => operations.kind === 'read';

const RUNNING = 'Running';
const BEING_STOPPED = 'Being stopped';

function stateText({ isStopping, isWaitingForLock, isQueued }: ServerOperation): string {
  if (isStopping) return BEING_STOPPED;
  if (isWaitingForLock) return 'Waiting for a lock';
  return isQueued ? 'Waiting for its turn' : RUNNING;
}

function stateTone(state: string): Tone {
  if (state === RUNNING) return 'success';
  return state === BEING_STOPPED ? 'muted' : 'warning';
}

const COLUMNS: readonly MongoColumn<ServerOperation>[] = [
  { name: 'Operation', text: operationTitle },
  { name: 'Command', text: ({ text }) => commandCell(text) },
  {
    name: 'Running for',
    isNumber: true,
    text: ({ durationMs }) => (durationMs === undefined ? undefined : millisText(durationMs)),
    sortBy: ({ durationMs }) => durationMs
  },
  { name: 'State', text: stateText, tone: stateTone },
  { name: 'Progress', text: ({ progress }) => progress },
  { name: 'Plan', text: ({ planSummary }) => planSummary },
  { name: 'Started by', text: sourceText },
  { name: 'Runs on', text: ({ shard, host }) => shard ?? host },
  { name: 'Id', text: ({ opId }) => opId || undefined }
];

const operationId = ({ shard = '', host = '', opId, name }: ServerOperation) =>
  `${shard}/${host}/${opId || name}`;

interface Outcome {
  readonly tone: 'info' | 'error';
  readonly text: string;
}

export function RunningOperations({
  connectionId,
  isActive,
  refreshSecs,
  onRefreshSecs,
  switcher
}: LogsViewProps) {
  const [showsBackground, setShowsBackground] = useState(false);
  const [filter, setFilter] = useState('');
  const read = useCallback(
    (signal: AbortSignal) => callMongo(connectionId, 'mongo.currentOp', {}, { signal }),
    [connectionId]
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
  const { stoppingId, outcome, stop } = useStopOperation(connectionId, reading.reload);
  const shown = useMemo(() => {
    const items = value?.operations.kind === 'read' ? value.operations.value.items : [];
    return showsBackground ? items : items.filter(operation => !isBackground(operation));
  }, [value, showsBackground]);
  const { row, open, select, close } = useOpenRow(shown, operationId);
  const canStop = (operation: ServerOperation) =>
    value !== undefined &&
    !value.stopRefusal &&
    !operation.stopRefusal &&
    !operation.isStopping &&
    reading.isConnected &&
    stoppingId === undefined;
  const ask = (operation: ServerOperation) => void stop(operation, value?.isRouter ?? false);

  return (
    <>
      <ScreenBar>
        {switcher}
        <FilterBox
          label="Filter operations"
          testId="mongo-running-filter"
          value={filter}
          onChange={setFilter}
        />
        <Toggle
          label="Server's own work"
          data-testid="mongo-running-background"
          checked={showsBackground}
          onChange={event => setShowsBackground(event.target.checked)}
        />
      </ScreenBar>
      {outcome && (
        <Notice testId="mongo-running-outcome" tone={outcome.tone}>
          {outcome.text}
        </Notice>
      )}
      <WithDrawer
        drawer={
          row && {
            title: operationTitle(row),
            body: (
              <OperationDetails
                operation={row}
                refusal={value?.stopRefusal ?? row.stopRefusal}
                isStopping={stoppingId === row.opId}
                canStop={canStop(row)}
                onStop={() => ask(row)}
              />
            )
          }
        }
        onClose={close}
      >
        <ReadingBody
          testId="mongo-running"
          connectionId={connectionId}
          failure="The running operations could not be read"
          reading={reading}
        >
          {({ operations, ownOnlyReason, stopRefusal }) =>
            operations.kind === 'refused' ? (
              <Notice testId="mongo-running-refused" tone="info">
                {operations.problem}
              </Notice>
            ) : (
              <>
                {ownOnlyReason && (
                  <Notice testId="mongo-running-own-only" tone="info">
                    Only your own operations are listed. {ownOnlyReason}
                  </Notice>
                )}
                {stopRefusal && (
                  <Notice testId="mongo-running-no-stop" tone="info">
                    {stopRefusal} Operations cannot be stopped from here.
                  </Notice>
                )}
                <MongoTable
                  tableKey="mongo-running"
                  testId="mongo-running-operations"
                  rows={shown}
                  rowId={operationId}
                  columns={COLUMNS}
                  filter={filter}
                  onOpen={open}
                  onSelect={select}
                  menuItems={operation => [
                    { divider: true },
                    {
                      label: 'Stop Operation…',
                      danger: true,
                      disabled: !canStop(operation),
                      onClick: () => ask(operation)
                    }
                  ]}
                  rowAction={operation =>
                    canStop(operation)
                      ? {
                          label: `Stop Operation ${operation.opId}…`,
                          icon: <Square size={12} />,
                          onClick: () => ask(operation)
                        }
                      : null
                  }
                  emptyText="Nothing runs right now."
                />
              </>
            )
          }
        </ReadingBody>
        <ReadingFooter
          testId="mongo-running"
          text={value && footerText(value, shown.length, showsBackground)}
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </WithDrawer>
    </>
  );
}

function footerText(
  { operations, isRouter }: MongoOperationsResult,
  shown: number,
  showsBackground: boolean
): string | undefined {
  if (operations.kind === 'refused') return undefined;
  const hidden = showsBackground ? 0 : operations.value.items.filter(isBackground).length;
  const cut = cutText(operations.value);
  return [
    summary(shown, hidden),
    cut && `${cut}, the longest first.`,
    isRouter && 'The list has the operations of this router and of all shards.'
  ]
    .filter(Boolean)
    .join(' ');
}

function summary(shown: number, hidden: number): string {
  const running =
    shown === 0
      ? 'Nothing runs right now.'
      : `${countText(shown)} ${shown === 1 ? 'operation' : 'operations'}.`;
  return hidden === 0 ? running : `${running} ${countText(hidden)} of the server's own are hidden.`;
}

function useStopOperation(connectionId: string, onStopped: () => void) {
  const [stoppingId, setStoppingId] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();

  const stop = async (operation: ServerOperation, isRouter: boolean) => {
    const isConfirmed = await hostDialogs.confirm({
      title: 'Stop Operation',
      message: stopQuestion(operation, isRouter),
      confirmText: 'Stop Operation',
      isDangerous: true
    });
    if (!isConfirmed) return;
    const { opId } = operation;
    setStoppingId(opId);
    setOutcome(undefined);
    try {
      const { outcome: end } = await callMongo(connectionId, 'mongo.killOp', { opId });
      const text =
        end === 'sent'
          ? `The server was told to stop operation ${opId}. It ends at its next safe point.`
          : `Operation ${opId} had already ended.`;
      setOutcome({ tone: 'info', text });
      onStopped();
    } catch (err) {
      setOutcome({ tone: 'error', text: errorMessage(err) });
    } finally {
      setStoppingId(undefined);
    }
  };
  return { stoppingId, outcome, stop };
}

function OperationDetails({
  operation,
  refusal,
  isStopping,
  canStop,
  onStop
}: {
  readonly operation: ServerOperation;
  /** Why it cannot be stopped from here. */
  readonly refusal: string | undefined;
  readonly isStopping: boolean;
  readonly canStop: boolean;
  readonly onStop: () => void;
}) {
  const { opId, text, durationMs, planSummary, progress, user, application, client, shard, host } =
    operation;
  return (
    <div data-testid="mongo-running-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailActions>
        {refusal ? (
          <span className="text-text-secondary text-xs">{refusal}</span>
        ) : (
          <Button
            variant="danger"
            size="sm"
            data-testid="mongo-running-stop"
            loading={isStopping}
            disabled={!canStop}
            onClick={onStop}
          >
            Stop Operation…
          </Button>
        )}
      </DetailActions>
      <DetailList
        details={[
          { label: 'State', value: stateText(operation) },
          { label: 'Progress', value: progress },
          {
            label: 'Running for',
            value: durationMs === undefined ? 'Not known' : millisText(durationMs)
          },
          { label: 'Plan', value: planSummary },
          { label: 'User', value: user },
          { label: 'Program', value: application },
          { label: 'Client', value: client },
          { label: 'Runs on', value: shard ?? host },
          { label: 'Id', value: opId }
        ]}
      />
      {text !== '{}' && <DetailText label="Command" text={text} />}
    </div>
  );
}
