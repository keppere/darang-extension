// ──────────────────────────────────────────────
// The Explain tab: how the server would run a query, or ran it when the user asked for that, as a tree of stages.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { Gauge, RefreshCw, Square } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, LogoLoader } from '@host/renderer/ui';
import { explainedCommand, measureRefusal } from '@ext/dialect-mongodb/shared/explainOps';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { PopupChoice } from '../table/PopupChoice';
import { ScreenBar } from '../table/ScreenBar';
import { ScreenFooter } from '../table/ScreenFooter';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import type { ExplainAnswer } from './explainState';
import type { MongoExplainTabPayload } from './explainTabKind';
import { planRows, type PlanRow } from './planRows';
import { PlanSummary } from './PlanSummary';
import { PlanTable } from './PlanTable';
import { amountText, queryText, stageHeading } from './planText';
import { RawAnswer } from './RawAnswer';
import { StageDetails } from './StageDetails';
import { SuggestedIndexForm } from './SuggestedIndexForm';
import { SuggestionLine } from './SuggestionLine';
import { useExplain, type Explain } from './useExplain';
import { useIndexSuggestion } from './useIndexSuggestion';

type ExplainView = 'plan' | 'raw';

const VIEWS: { value: ExplainView; label: string }[] = [
  { value: 'plan', label: 'Plan' },
  { value: 'raw', label: 'Raw Answer' }
];

export function MongoExplainTab({ tabId, payload }: TabViewProps<'mongo-explain'>) {
  return <ExplainedQuery key={payload.askId} tabId={tabId} payload={payload} />;
}

function ExplainedQuery({
  tabId,
  payload
}: {
  readonly tabId: string;
  readonly payload: MongoExplainTabPayload;
}) {
  const explain = useExplain(tabId, payload);
  const [builtNotice, setBuiltNotice] = useState<string>();
  const { state, dispatch, isConnected } = explain;
  const { answer, load } = state;
  const isLoading = isConnected && load.kind === 'loading';
  const planAgain = () => dispatch({ type: 'explain', mode: 'queryPlanner', confirmed: false });

  return (
    <div data-testid="mongo-explain-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <QueryBar payload={payload} explain={explain} isLoading={isLoading} onPlanAgain={planAgain} />
      <Notices payload={payload} explain={explain} />
      {builtNotice && (
        <Notice testId="mongo-explain-built" tone="info">
          {builtNotice}
        </Notice>
      )}
      <div className="flex min-h-0 flex-1 flex-col" aria-busy={isLoading}>
        {answer ? (
          <Plan
            payload={payload}
            answer={answer}
            isConnected={isConnected}
            onIndexBuilt={(name, existed) => {
              setBuiltNotice(
                existed
                  ? `The same index is there already: ${name}`
                  : `Index ${name} was created, and the query was planned again.`
              );
              planAgain();
            }}
          />
        ) : (
          <NoAnswer
            connectionId={payload.connectionId}
            load={load}
            isConnected={isConnected}
            onRetry={planAgain}
          />
        )}
      </div>
    </div>
  );
}

/** What is explained, and the two ways to ask about it. */
function QueryBar({
  payload: { query },
  explain: { dispatch, isConnected },
  isLoading,
  onPlanAgain
}: {
  readonly payload: MongoExplainTabPayload;
  readonly explain: Explain;
  readonly isLoading: boolean;
  readonly onPlanAgain: () => void;
}) {
  const { text, refusal } = useMemo(
    () => ({ text: queryText(query), refusal: measureRefusal(query) }),
    [query]
  );

  const measure = async () => {
    const reasons = guardMongoCommand(explainedCommand(query)).confirm;
    const mayRun =
      reasons.length === 0 ||
      (await hostDialogs.confirm({
        title: 'Run this query?',
        message: reasons.join(' '),
        confirmText: 'Run'
      }));
    if (!mayRun) return;
    dispatch({ type: 'explain', mode: 'executionStats', confirmed: reasons.length > 0 });
  };

  return (
    <ScreenBar>
      <pre
        data-testid="mongo-explain-query"
        className="text-text-primary m-0 max-h-20 min-w-40 flex-1 overflow-auto px-1 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text"
      >
        {text}
      </pre>
      {isLoading ? (
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-explain-stop"
          onClick={() => dispatch({ type: 'stop' })}
        >
          <Square size={13} aria-hidden="true" />
          Stop
        </Button>
      ) : (
        <>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-explain-again"
            title="Ask for the plan again, without running the query"
            disabled={!isConnected}
            onClick={onPlanAgain}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Plan Again
          </Button>
          {/* A disabled button shows no tooltip of its own. */}
          <span title={refusal}>
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-explain-measure"
              title={
                refusal
                  ? undefined
                  : 'Runs the query on the server, for a minute at most, and counts what each stage does. Its documents are not loaded.'
              }
              disabled={!isConnected || refusal !== undefined}
              onClick={() => void measure()}
            >
              <Gauge size={13} aria-hidden="true" />
              Run and Measure
            </Button>
          </span>
        </>
      )}
    </ScreenBar>
  );
}

function Notices({
  payload: { query, connectionId },
  explain: {
    state: { answer, load },
    isConnected
  }
}: {
  readonly payload: MongoExplainTabPayload;
  readonly explain: Explain;
}) {
  const refusal = measureRefusal(query);
  return (
    <>
      {refusal && (
        <Notice testId="mongo-explain-plan-only" tone="info">
          {refusal}
        </Notice>
      )}
      {answer && !isConnected && (
        <Notice testId="mongo-explain-disconnected" tone="warning">
          Disconnected. This plan was read before.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {answer && load.kind === 'failed' && (
        <Notice testId="mongo-explain-error" tone="error">
          <span className="min-w-0 wrap-anywhere">{load.message}</span>
        </Notice>
      )}
      {answer && load.kind === 'stopped' && (
        <Notice testId="mongo-explain-stopped" tone="info">
          Stopped. The answer below is from before.
        </Notice>
      )}
      {answer?.plan.error && (
        <Notice testId="mongo-explain-query-error" tone="error">
          <span className="min-w-0 wrap-anywhere">
            The query failed while it ran: {answer.plan.error}
          </span>
        </Notice>
      )}
    </>
  );
}

const rowId = ({ id }: PlanRow) => id;

function Plan({
  payload,
  answer: { plan, reply },
  isConnected,
  onIndexBuilt
}: {
  readonly payload: MongoExplainTabPayload;
  readonly answer: ExplainAnswer;
  readonly isConnected: boolean;
  readonly onIndexBuilt: (name: string, existed: boolean) => void;
}) {
  const { connectionId, database, collection } = payload;
  const [view, setView] = useState<ExplainView>('plan');
  const [showsRejected, setShowsRejected] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const reading = useIndexSuggestion(payload, plan, isConnected);
  const rows = useMemo(() => planRows(plan, showsRejected), [plan, showsRejected]);
  const { row, open, select, close } = useOpenRow(rows, rowId);
  const suggestion =
    reading.kind === 'known' && reading.suggestion.kind === 'index'
      ? reading.suggestion
      : undefined;

  const drawer = () => {
    if (isCreating && suggestion && collection !== undefined) {
      return {
        title: 'Index for this query',
        body: (
          <SuggestedIndexForm
            target={{ connectionId, database, collection }}
            suggestion={suggestion}
            onClose={() => setIsCreating(false)}
            onCreated={({ name, existed }) => {
              setIsCreating(false);
              onIndexBuilt(name, existed);
            }}
          />
        )
      };
    }
    if (row?.kind !== 'stage') return undefined;
    return { title: stageHeading(row.node).name, body: <StageDetails node={row.node} /> };
  };

  const stageCount = rows.filter(({ kind }) => kind === 'stage').length;
  const rejectedCount = plan.rejectedPlans.length;
  return (
    <WithDrawer
      drawer={view === 'plan' ? drawer() : undefined}
      onClose={() => {
        setIsCreating(false);
        close();
      }}
    >
      <PlanSummary plan={plan} />
      {view === 'raw' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <RawAnswer reply={reply} />
        </div>
      ) : (
        <>
          <SuggestionLine
            hasCollection={collection !== undefined}
            reading={reading}
            isConnected={isConnected}
            isOpen={isCreating}
            onOpen={() => {
              close();
              setIsCreating(true);
            }}
          />
          <PlanTable
            rows={rows}
            hasNumbers={plan.executed}
            onOpen={next => {
              setIsCreating(false);
              open(next);
            }}
            onSelect={select}
          />
        </>
      )}
      <ScreenFooter
        text={
          view === 'plan' &&
          `${amountText(stageCount, 'stage')} · the result is on top, and each stage gets its documents from the ones below it`
        }
        refreshTestId="mongo-explain-refresh"
      >
        {view === 'plan' && rejectedCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="mongo-explain-rejected-toggle"
            aria-expanded={showsRejected}
            onClick={() => setShowsRejected(!showsRejected)}
          >
            {showsRejected ? 'Hide' : 'Show'} {amountText(rejectedCount, 'Rejected Plan')}
          </Button>
        )}
        <PopupChoice
          label="View"
          testId="mongo-explain-view"
          value={view}
          options={VIEWS}
          onChange={setView}
        />
      </ScreenFooter>
    </WithDrawer>
  );
}

function NoAnswer({
  connectionId,
  load,
  isConnected,
  onRetry
}: {
  readonly connectionId: string;
  readonly load: Explain['state']['load'];
  readonly isConnected: boolean;
  readonly onRetry: () => void;
}) {
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-explain-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (load.kind === 'failed' || load.kind === 'stopped') {
    const hasFailed = load.kind === 'failed';
    return (
      <CentredMessage
        testId={hasFailed ? 'mongo-explain-error' : 'mongo-explain-stopped'}
        title={hasFailed ? 'The query could not be explained' : 'Stopped'}
      >
        {hasFailed && (
          <p role="alert" className="text-error m-0 max-w-xl wrap-anywhere">
            {load.message}
          </p>
        )}
        <Button variant="secondary" size="sm" data-testid="mongo-explain-retry" onClick={onRetry}>
          Plan Again
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-explain-loading">
      <LogoLoader size="md" />
    </div>
  );
}
