// ──────────────────────────────────────────────
// The Changes tab: what is inserted, updated and deleted in a collection or a whole database, as it happens.
// ──────────────────────────────────────────────

import type { Dispatch, KeyboardEvent } from 'react';
import { Check, ChevronDown, Eraser, Pause, Play } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, Input } from '@host/renderer/ui';
import { MONGO_CHANGE_KINDS, type MongoChangeKind } from '@ext/dialect-mongodb/shared/changes';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { TextProblem } from '../documents/TextProblem';
import { PopupMenuButton } from '../table/PopupChoice';
import { ScreenBar } from '../table/ScreenBar';
import { ScreenFooter } from '../table/ScreenFooter';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { ChangeDetails } from './ChangeDetails';
import { changeCells } from './changeRows';
import {
  filterConfirmations,
  wantsStream,
  type ChangesAction,
  type ChangesState,
  type ChangesStatus
} from './changesState';
import { changeId, ChangesTable } from './ChangesTable';
import { useMongoChanges } from './useMongoChanges';

const KIND_LABELS: Readonly<Record<MongoChangeKind, string>> = {
  insert: 'Inserts',
  update: 'Updates',
  delete: 'Deletes'
};

const STATUS_BADGES: Readonly<
  Record<
    ChangesStatus['kind'],
    { label: string; variant: 'success' | 'info' | 'warning' | 'error' }
  >
> = {
  starting: { label: 'Starting…', variant: 'info' },
  watching: { label: 'Live', variant: 'success' },
  reconnecting: { label: 'Reconnecting…', variant: 'warning' },
  paused: { label: 'Paused', variant: 'warning' },
  over: { label: 'Ended', variant: 'warning' },
  failed: { label: 'Stopped', variant: 'error' }
};
const DISCONNECTED_BADGE = { label: 'Disconnected', variant: 'warning' } as const;

/** The server keeps changes for a limited time, so a stream cannot go on after too long a break. */
const HISTORY_LOST = 'ChangeStreamHistoryLost';
const FILTER_PROBLEM_ID = 'mongo-changes-filter-problem';

interface PartProps {
  readonly state: ChangesState;
  readonly dispatch: Dispatch<ChangesAction>;
}

export function MongoChangesTab({ tabId, isActive, payload }: TabViewProps<'mongo-changes'>) {
  const { connectionId, database, collection } = payload;
  const { state, dispatch, isConnected } = useMongoChanges(tabId, payload);
  const { status, entries, missing } = state;
  const { row, open, select, close } = useOpenRow(entries, changeId);
  const name = collection === undefined ? database : `${database}.${collection}`;
  const badge = isConnected ? STATUS_BADGES[status.kind] : DISCONNECTED_BADGE;

  if (status.kind === 'failed' && status.code === 'MONGO_NO_CHANGE_STREAMS') return <Standalone />;
  return (
    <div data-testid="mongo-changes-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <ChangesBar state={state} dispatch={dispatch} />
      <ChangesNotices
        connectionId={connectionId}
        isConnected={isConnected}
        state={state}
        dispatch={dispatch}
      />
      <WithDrawer
        drawer={
          row && {
            title: `${row.change.operation} ${changeCells(row.change).key}`,
            body: <ChangeDetails key={row.id} entry={row} isVisible={isActive} />
          }
        }
        onClose={close}
      >
        {entries.length > 0 ? (
          <ChangesTable
            entries={entries}
            showsCollection={collection === undefined}
            onOpen={open}
            onSelect={select}
          />
        ) : (
          <div className="min-h-0 flex-1">
            <CentredMessage testId="mongo-changes-empty" title="No changes yet">
              <p className="m-0">
                {status.kind === 'paused'
                  ? `Paused. What changes in ${name} meanwhile appears once you resume.`
                  : `What changes in ${name} from now on appears here.`}
              </p>
              {state.isSharded && status.kind !== 'paused' && (
                <p className="m-0">
                  On a sharded cluster where little is written, it can take about ten seconds.
                </p>
              )}
            </CentredMessage>
          </div>
        )}
        <ScreenFooter
          text={
            <span className="flex items-center gap-2">
              <Badge variant={badge.variant} data-testid="mongo-changes-status">
                {badge.label}
              </Badge>
              <span data-testid="mongo-changes-count">
                {entries.length.toLocaleString('en-US')} shown
                {missing > 0 && `, ${missing.toLocaleString('en-US')} older or too fast to show`}
              </span>
            </span>
          }
          refreshTestId="mongo-changes-refresh"
        />
      </WithDrawer>
    </div>
  );
}

function Standalone() {
  return (
    <CentredMessage
      testId="mongo-changes-standalone"
      title="This server cannot report changes as they happen"
    >
      <p className="m-0 max-w-lg">
        It runs on its own, and only a replica set or a sharded cluster has change streams. A single
        server can be a replica set too: start it with a replica set name and run rs.initiate()
        once.
      </p>
    </CentredMessage>
  );
}

function ChangesBar({ state, dispatch }: PartProps) {
  const { filterText, problem, entries, status } = state;
  const apply = async () => {
    const reasons = filterConfirmations(filterText);
    const mayRun =
      reasons.length === 0 ||
      (await hostDialogs.confirm({
        title: 'Use this filter?',
        message: reasons.join(' '),
        confirmText: 'Use'
      }));
    if (mayRun) dispatch({ type: 'applyFilter' });
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void apply();
  };
  return (
    <ScreenBar>
      <div className="min-w-56 flex-1">
        <Input
          size="sm"
          aria-label="Filter"
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? FILTER_PROBLEM_ID : undefined}
          data-testid="mongo-changes-filter"
          value={filterText}
          placeholder='Filter on the server: { "fullDocument.status": "open" }'
          spellCheck={false}
          className={`font-mono! ${problem ? 'border-error!' : ''}`}
          onChange={event => dispatch({ type: 'editFilter', text: event.target.value })}
          onKeyDown={handleKeyDown}
        />
      </div>
      <Button
        variant="secondary"
        size="sm"
        data-testid="mongo-changes-filter-apply"
        onClick={() => void apply()}
      >
        Filter
      </Button>
      <KindsChoice query={state.query} dispatch={dispatch} />
      {wantsStream(state) && (
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-changes-pause"
          onClick={() => dispatch({ type: 'pause' })}
        >
          <Pause size={13} aria-hidden="true" />
          Pause
        </Button>
      )}
      {status.kind === 'paused' && (
        <Button
          variant="primary"
          size="sm"
          data-testid="mongo-changes-resume"
          title="Also shows what changed during the pause"
          onClick={() => dispatch({ type: 'resume' })}
        >
          <Play size={13} aria-hidden="true" />
          Resume
        </Button>
      )}
      <Button
        variant="secondary"
        size="sm"
        data-testid="mongo-changes-clear"
        disabled={entries.length === 0}
        onClick={() => dispatch({ type: 'clear' })}
      >
        <Eraser size={13} aria-hidden="true" />
        Clear
      </Button>
      {problem && (
        <div className="basis-full">
          <TextProblem
            id={FILTER_PROBLEM_ID}
            testId="mongo-changes-filter-problem"
            text={filterText}
            problem={problem}
          />
        </div>
      )}
    </ScreenBar>
  );
}

function KindsChoice({
  query: { kinds, withDocuments },
  dispatch
}: {
  readonly query: ChangesState['query'];
  readonly dispatch: Dispatch<ChangesAction>;
}) {
  const names = MONGO_CHANGE_KINDS.filter(kind => kinds.includes(kind)).map(
    kind => KIND_LABELS[kind]
  );
  const shown =
    names.length === MONGO_CHANGE_KINDS.length ? 'All Changes' : names.join(', ') || 'No Kinds';
  const mark = (isOn: boolean) => ({ active: isOn, icon: isOn ? <Check size={12} /> : ' ' });
  return (
    <PopupMenuButton
      label={`Changes to show: ${shown}`}
      testId="mongo-changes-kinds"
      variant="secondary"
      items={() => [
        ...MONGO_CHANGE_KINDS.map(kind => ({
          label: KIND_LABELS[kind],
          ...mark(kinds.includes(kind)),
          onClick: () => dispatch({ type: 'toggleKind', kind })
        })),
        { divider: true },
        {
          label: 'Read the Document after an Update',
          ...mark(withDocuments),
          onClick: () => dispatch({ type: 'toggleDocuments' })
        }
      ]}
    >
      {shown}
      <ChevronDown size={12} aria-hidden="true" />
    </PopupMenuButton>
  );
}

function ChangesNotices({
  connectionId,
  isConnected,
  state: { status, positionEjson },
  dispatch
}: PartProps & { readonly connectionId: string; readonly isConnected: boolean }) {
  if (!isConnected) {
    return (
      <Notice testId="mongo-changes-disconnected" tone="warning">
        Disconnected.
        {positionEjson !== undefined && ' What changes meanwhile is shown once you connect again.'}
        <ConnectButton connectionId={connectionId} />
      </Notice>
    );
  }
  const fromNow = (
    <Button
      variant="secondary"
      size="sm"
      data-testid="mongo-changes-from-now"
      onClick={() => dispatch({ type: 'watchFromNow' })}
    >
      Watch from Now
    </Button>
  );
  switch (status.kind) {
    case 'reconnecting':
      return (
        <Notice testId="mongo-changes-reconnecting" tone="warning">
          <span className="min-w-0 break-words">
            {status.message} Trying again from the last change shown.
          </span>
        </Notice>
      );
    case 'over':
      return (
        <Notice testId="mongo-changes-over" tone="info">
          It was dropped or renamed, so nothing more can come.
          {fromNow}
        </Notice>
      );
    case 'failed':
      return (
        <Notice testId="mongo-changes-error" tone="error">
          <span className="min-w-0 break-words">
            {status.code === HISTORY_LOST
              ? 'The server no longer keeps the changes since the last one shown.'
              : status.message}
          </span>
          {status.code !== HISTORY_LOST && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-changes-retry"
              onClick={() => dispatch({ type: 'resume' })}
            >
              Retry
            </Button>
          )}
          {fromNow}
        </Notice>
      );
    default:
      return null;
  }
}
