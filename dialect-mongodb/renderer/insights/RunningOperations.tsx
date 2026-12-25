import { useCallback, useState } from 'react';
import { Button, Toggle } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/dialogs';
import type { MongoOperationsResult } from '@ext/dialect-mongodb/shared/insightsOps';
import { isBackground, type ServerOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import { errorMessage } from '@shared/utils/errors';
import { Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import {
  CELL_CLASS,
  countText,
  cutText,
  DataTable,
  LongName,
  Problem,
  ROW_CLASS,
  StateLabel,
  UNKNOWN
} from '../topology/topologyParts';
import { CommandText, millisText, ReadingBody, RefreshControls, Toolbar } from './insightsParts';
import type { LogsViewProps } from './MongoLogsTab';
import { operationTitle, stopQuestion } from './serverChanges';
import { keepLatest, usePolledRead } from './usePolledRead';

const isReadable = ({ operations }: MongoOperationsResult) => operations.kind === 'read';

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
  const { stoppingId, outcome, stop } = useStopOperation(connectionId, reading.reload);

  return (
    <>
      <Toolbar>
        {switcher}
        <Toggle
          label="Server's own work"
          data-testid="mongo-running-background"
          checked={showsBackground}
          onChange={event => setShowsBackground(event.target.checked)}
        />
        <RefreshControls
          testId="mongo-running"
          reading={reading}
          refreshSecs={refreshSecs}
          onRefreshSecs={onRefreshSecs}
          onReload={reading.reload}
        />
      </Toolbar>
      {outcome && (
        <Notice testId="mongo-running-outcome" tone={outcome.tone}>
          {outcome.text}
        </Notice>
      )}
      <ReadingBody
        testId="mongo-running"
        connectionId={connectionId}
        failure="The running operations could not be read"
        reading={reading}
      >
        {result => (
          <Operations
            result={result}
            showsBackground={showsBackground}
            stoppingId={stoppingId}
            isConnected={reading.isConnected}
            onStop={operation => void stop(operation, result.isRouter)}
          />
        )}
      </ReadingBody>
    </>
  );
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

function Operations({
  result: { isRouter, operations, ownOnlyReason, stopRefusal },
  showsBackground,
  stoppingId,
  isConnected,
  onStop
}: {
  readonly result: MongoOperationsResult;
  readonly showsBackground: boolean;
  readonly stoppingId: string | undefined;
  readonly isConnected: boolean;
  readonly onStop: (operation: ServerOperation) => void;
}) {
  if (operations.kind === 'refused') return <Problem>{operations.problem}</Problem>;
  const { items } = operations.value;
  const background = items.filter(isBackground).length;
  const shown = showsBackground ? items : items.filter(operation => !isBackground(operation));
  const cut = cutText(operations.value);
  return (
    <div className="flex flex-col gap-2">
      {ownOnlyReason && <Problem>Only your own operations are listed. {ownOnlyReason}</Problem>}
      {stopRefusal && <Problem>{stopRefusal} Operations cannot be stopped from here.</Problem>}
      <p data-testid="mongo-running-summary" className="text-text-secondary m-0 text-xs">
        {summary(shown.length, showsBackground ? 0 : background)}
        {cut && ` ${cut}, the longest first.`}
        {isRouter && ' The list has the operations of this router and of all shards.'}
      </p>
      {shown.length > 0 && (
        <DataTable headings={['Operation', 'Running for', 'State', 'Plan', 'Started by']}>
          {shown.map(operation => (
            <OperationRow
              key={`${operation.shard ?? ''}/${operation.host ?? ''}/${operation.opId || operation.name}`}
              operation={operation}
              isStopping={stoppingId === operation.opId}
              canStop={isConnected && !stopRefusal && stoppingId === undefined}
              hasStop={!stopRefusal}
              onStop={onStop}
            />
          ))}
        </DataTable>
      )}
    </div>
  );
}

function summary(shown: number, hidden: number): string {
  const running =
    shown === 0
      ? 'Nothing runs right now.'
      : `${countText(shown)} ${shown === 1 ? 'operation' : 'operations'}.`;
  return hidden === 0 ? running : `${running} ${countText(hidden)} of the server's own are hidden.`;
}

function OperationRow({
  operation,
  isStopping,
  canStop,
  hasStop,
  onStop
}: {
  readonly operation: ServerOperation;
  readonly isStopping: boolean;
  readonly canStop: boolean;
  readonly hasStop: boolean;
  readonly onStop: (operation: ServerOperation) => void;
}) {
  const { opId, text, durationMs, planSummary, stopRefusal, user, application, client } = operation;
  const source = [user, application, client].filter(value => value !== undefined);
  const title = operationTitle(operation);
  return (
    <tr className={ROW_CLASS} data-testid="mongo-running-operation" data-owner={operation.owner}>
      <td className={`${CELL_CLASS} min-w-72`}>
        <div className="flex flex-col gap-0.5">
          <div className="flex items-start justify-between gap-2">
            <span className="text-text-primary font-medium wrap-anywhere">{title}</span>
            {hasStop && !stopRefusal && (
              <Button
                variant="danger"
                size="sm"
                data-testid="mongo-running-stop"
                aria-label={`Stop operation ${opId}: ${title}`}
                loading={isStopping}
                disabled={!canStop || operation.isStopping}
                onClick={() => onStop(operation)}
              >
                Stop…
              </Button>
            )}
          </div>
          <span className="text-text-muted font-mono">{opId}</span>
          {stopRefusal && <span className="text-text-secondary">{stopRefusal}</span>}
          {text !== '{}' && <CommandText text={text} />}
        </div>
      </td>
      <td className={`${CELL_CLASS} whitespace-nowrap tabular-nums`}>
        {durationMs === undefined ? UNKNOWN : millisText(durationMs)}
      </td>
      <td className={CELL_CLASS}>
        <OperationState operation={operation} />
      </td>
      <td className={CELL_CLASS}>{planSummary ? <LongName>{planSummary}</LongName> : UNKNOWN}</td>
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

function OperationState({ operation }: { readonly operation: ServerOperation }) {
  const { isStopping, isWaitingForLock, isQueued, progress, shard, host } = operation;
  const [tone, state] = isStopping
    ? (['unknown', 'Being stopped'] as const)
    : isWaitingForLock
      ? (['attention', 'Waiting for a lock'] as const)
      : isQueued
        ? (['attention', 'Waiting for its turn'] as const)
        : (['good', 'Running'] as const);
  const place = shard ?? host;
  return (
    <div className="flex flex-col gap-0.5">
      <StateLabel tone={tone}>{state}</StateLabel>
      {progress && <span className="text-text-secondary wrap-anywhere">{progress}</span>}
      {place && <span className="text-text-secondary font-mono">{place}</span>}
    </div>
  );
}
