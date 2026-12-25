// ──────────────────────────────────────────────
// The Explain tab: how the server would run a query, or ran it when the user asked for that, as a tree of stages.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { Gauge, RefreshCw, Square, Workflow } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import { explainedCommand, measureRefusal } from '@ext/dialect-mongodb/shared/explainOps';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import type { ExplainAnswer } from './explainState';
import type { MongoExplainTabPayload } from './explainTabKind';
import { PlanStages, PlanSummary } from './PlanView';
import { queryText } from './planText';
import { RawAnswer } from './RawAnswer';
import { SuggestionCard } from './SuggestionCard';
import { useExplain, type Explain } from './useExplain';
import { useIndexSuggestion } from './useIndexSuggestion';

type ExplainView = 'plan' | 'raw';

const VIEWS: { value: ExplainView; label: string }[] = [
  { value: 'plan', label: 'Plan' },
  { value: 'raw', label: 'Raw answer' }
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
  const [view, setView] = useState<ExplainView>('plan');
  const [builtNotice, setBuiltNotice] = useState<string>();
  const { state, dispatch, isConnected } = explain;
  const { answer, load } = state;
  const isLoading = isConnected && load.kind === 'loading';
  const planAgain = () => dispatch({ type: 'explain', mode: 'queryPlanner', confirmed: false });

  return (
    <div data-testid="mongo-explain-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <Header payload={payload} explain={explain} isLoading={isLoading} onPlanAgain={planAgain} />
      <QueryPart payload={payload} />
      {answer && !isConnected && (
        <Notice testId="mongo-explain-disconnected" tone="warning">
          Disconnected. This plan was read before.
          <ConnectButton connectionId={payload.connectionId} />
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
      {builtNotice && (
        <Notice testId="mongo-explain-built" tone="info">
          {builtNotice}
        </Notice>
      )}
      <div className="flex min-h-0 flex-1 flex-col" aria-busy={isLoading}>
        {answer ? (
          <>
            <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1.5">
              <SegmentedControl
                size="sm"
                ariaLabel="View"
                value={view}
                options={VIEWS}
                onChange={setView}
              />
              <Badge data-testid="mongo-explain-mode" className="ml-auto">
                {answer.mode === 'executionStats' ? 'Ran and measured' : 'Planned, not run'}
              </Badge>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {view === 'raw' ? (
                <RawAnswer reply={answer.reply} />
              ) : (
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
              )}
            </div>
          </>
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

function Header({
  payload,
  explain: { dispatch, isConnected },
  isLoading,
  onPlanAgain
}: {
  readonly payload: MongoExplainTabPayload;
  readonly explain: Explain;
  readonly isLoading: boolean;
  readonly onPlanAgain: () => void;
}) {
  const { database, collection, query } = payload;
  const refusal = useMemo(() => measureRefusal(query), [query]);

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
    <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1.5">
      <Workflow size={14} className="text-accent shrink-0" aria-hidden="true" />
      <h2 className="text-text-primary m-0 min-w-0 truncate font-mono text-sm font-semibold">
        {collection === undefined ? database : `${database}.${collection}`}
      </h2>
      <div className="ml-auto flex shrink-0 items-center gap-2">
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
              Plan again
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
                Run and measure
              </Button>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/** What is explained, and why it can only be planned when that is so. */
function QueryPart({ payload: { query } }: { readonly payload: MongoExplainTabPayload }) {
  const { text, refusal } = useMemo(
    () => ({ text: queryText(query), refusal: measureRefusal(query) }),
    [query]
  );
  return (
    <div className="border-border-subtle flex flex-col gap-1 border-b px-3 py-2 text-xs">
      <pre
        data-testid="mongo-explain-query"
        className="text-text-primary m-0 max-h-24 overflow-auto font-mono wrap-anywhere whitespace-pre-wrap select-text"
      >
        {text}
      </pre>
      {refusal && (
        <p className="text-text-secondary m-0" data-testid="mongo-explain-plan-only">
          {refusal}
        </p>
      )}
    </div>
  );
}

function Plan({
  payload,
  answer: { plan },
  isConnected,
  onIndexBuilt
}: {
  readonly payload: MongoExplainTabPayload;
  readonly answer: ExplainAnswer;
  readonly isConnected: boolean;
  readonly onIndexBuilt: (name: string, existed: boolean) => void;
}) {
  const { connectionId, database, collection } = payload;
  const reading = useIndexSuggestion(payload, plan, isConnected);
  return (
    <div className="flex flex-col gap-5 p-3">
      <PlanSummary plan={plan} />
      <SuggestionCard
        target={collection === undefined ? undefined : { connectionId, database, collection }}
        reading={reading}
        isConnected={isConnected}
        onCreated={({ name, existed }) => onIndexBuilt(name, existed)}
      />
      <PlanStages plan={plan} />
    </div>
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
          Plan again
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
