import { useMemo, useState } from 'react';
import { Check, Download, RotateCcw, Square, X } from 'lucide-react';
import { Button, SegmentedControl, VirtualTree } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import type {
  HttpRunEntry,
  HttpRunExportFormat,
  HttpRunRequestName
} from '@ext/http/shared/run/run.types';
import { errorMessage } from '@shared/utils/errors';
import { MethodLabel } from '../collections/MethodLabel';
import { httpApi } from '../http.api';
import { AskPanel } from '../request/AskPanel';
import { SplitView } from '../request/SplitView';
import { formatDuration, statusColor } from '../response/replyTexts';
import { RunEntryDetail } from './RunEntryDetail';
import { answerRun, type RunReport } from './runs.store';
import { failureText, runStateText } from './runTexts';

const ROW_PX = 30;

type Shown = 'all' | 'failed';

interface EntryRowProps {
  entry: HttpRunEntry;
  request: HttpRunRequestName;
  hasIterations: boolean;
  isSelected: boolean;
  onSelect: () => void;
}

function EntryRow({ entry, request, hasIterations, isSelected, onSelect }: EntryRowProps) {
  const { iteration, status, timeMs, failure } = entry;
  const Icon = failure ? X : Check;
  const word = failure ? 'Failed' : 'Passed';
  return (
    <Button
      variant="ghost"
      className={`h-[30px] w-full justify-start rounded-none ${isSelected ? 'bg-accent-subtle' : ''}`}
      aria-current={isSelected || undefined}
      data-testid="http-run-entry"
      onClick={onSelect}
    >
      <span className="flex w-full min-w-0 items-center gap-3 text-left text-xs">
        <span
          role="img"
          aria-label={word}
          title={word}
          className={`shrink-0 ${failure ? 'text-status-error' : 'text-status-success'}`}
        >
          <Icon size={13} aria-hidden />
        </span>
        {hasIterations && (
          <span className="text-text-muted w-12 shrink-0 text-right" title="Iteration">
            {iteration}
          </span>
        )}
        <MethodLabel method={request.method} />
        <span className="text-text-primary max-w-[40%] shrink-0 truncate">
          {[...request.path, request.name].join(' / ')}
        </span>
        {request.environment && (
          <span
            className="text-text-muted max-w-[20%] shrink-0 truncate"
            title="Its own environment"
            data-testid="http-run-entry-environment"
          >
            {request.environment.name}
          </span>
        )}
        <span className="text-text-secondary min-w-0 flex-1 truncate">
          {failureText(entry) || entry.notes?.[0]}
        </span>
        <span
          className={`w-16 shrink-0 text-right font-semibold ${status === undefined ? 'text-status-error' : statusColor(status)}`}
        >
          {status ?? 'No reply'}
        </span>
        <span className="text-text-muted w-16 shrink-0 text-right">
          {timeMs === undefined ? '' : formatDuration(timeMs)}
        </span>
      </span>
    </Button>
  );
}

async function attempt(title: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (err) {
    await hostDialogs.alert({ title, message: errorMessage(err) });
  }
}

function ReportBar({ report, onRunAgain }: { report: RunReport; onRunAgain: () => void }) {
  const { runId, state, totals, isGone } = report;
  const isRunning = state === 'running';
  const save = (format: HttpRunExportFormat) =>
    void attempt('The report was not saved', () => httpApi.exportRun(runId, format));
  return (
    <div className="border-border-subtle flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2 text-xs">
      <span role="status" className="text-text-primary font-semibold" data-testid="http-run-state">
        {runStateText(report)}
      </span>
      <span data-testid="http-run-totals">
        <span className="text-status-success">{totals.passed.toLocaleString('en')} passed</span>
        {', '}
        <span className={totals.failed > 0 ? 'text-status-error' : 'text-text-secondary'}>
          {totals.failed.toLocaleString('en')} failed
        </span>
        {totals.checksPassed + totals.checksFailed > 0 && (
          <span className="text-text-secondary">
            {`. Checks: ${totals.checksPassed.toLocaleString('en')} passed, ${totals.checksFailed.toLocaleString('en')} failed`}
          </span>
        )}
      </span>
      <div className="ml-auto flex gap-2">
        {isRunning ? (
          <Button
            size="sm"
            icon={<Square size={13} />}
            onClick={() =>
              void attempt('The run was not cancelled', () => httpApi.cancelRun(runId))
            }
          >
            Cancel run
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              icon={<Download size={13} />}
              disabled={isGone}
              onClick={() => save('json')}
            >
              Save as JSON
            </Button>
            <Button
              size="sm"
              icon={<Download size={13} />}
              disabled={isGone}
              onClick={() => save('junit')}
            >
              Save as JUnit XML
            </Button>
            <Button size="sm" icon={<RotateCcw size={13} />} onClick={onRunAgain}>
              Run again…
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export interface RunReportViewProps {
  report: RunReport;
  isVisible: boolean;
  onRunAgain: () => void;
}

/** What a run did so far, or did. */
export function RunReportView({ report, isVisible, onRunAgain }: RunReportViewProps) {
  const { info, entries, totals, ask, state, isGone } = report;
  const [shown, setShown] = useState<Shown>('all');
  const [selected, setSelected] = useState<number>();
  const rows = useMemo(() => {
    const all = entries.map((entry, index) => ({ entry, index }));
    return shown === 'all' ? all : all.filter(({ entry }) => entry.failure);
  }, [entries, shown]);

  const list = (
    <VirtualTree
      rows={rows}
      getRowId={({ index }) => String(index)}
      estimateRowSize={() => ROW_PX}
      isVisible={isVisible}
      className="min-h-0 flex-1 overflow-y-auto"
      emptyState={
        <p className="text-text-muted p-6 text-center text-xs">
          {shown === 'failed' && entries.length > 0
            ? 'Nothing failed.'
            : state === 'running'
              ? 'Waiting for the first reply.'
              : 'Nothing was answered.'}
        </p>
      }
      renderRow={({ entry, index }) => (
        <EntryRow
          entry={entry}
          request={info.requests[entry.request]}
          hasIterations={info.iterations > 1}
          isSelected={index === selected}
          onSelect={() => setSelected(index === selected ? undefined : index)}
        />
      )}
    />
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="http-run-report">
      <ReportBar report={report} onRunAgain={onRunAgain} />
      {ask && (
        <div className="shrink-0 p-3">
          <AskPanel
            key={ask.askId}
            ask={ask}
            onAnswer={answer =>
              void attempt('The answer did not arrive', () => answerRun(report, answer))
            }
          />
          <p className="text-text-secondary mt-2 mb-0 text-xs">
            {ask.environmentName !== undefined &&
              `The request uses the environment ${ask.environmentName}. `}
            Your answer holds for the rest of this run.
          </p>
        </div>
      )}
      <div className="border-border-subtle flex shrink-0 items-center gap-3 border-b px-3 py-1.5">
        <SegmentedControl
          size="sm"
          ariaLabel="Requests to show"
          value={shown}
          onChange={setShown}
          options={[
            { value: 'all', label: 'All' },
            { value: 'failed', label: `Failed (${totals.failed.toLocaleString('en')})` }
          ]}
        />
        <p className="text-text-muted m-0 min-w-0 truncate text-xs">
          {isGone
            ? 'This run was ended from outside, and its report can no longer be saved.'
            : `This report is not saved. It is gone when you close this tab${state === 'running' ? ', and the run stops' : ''}.`}
        </p>
        {state === 'cancelled' && !isGone && entries.length < totals.planned && (
          <p className="text-text-muted m-0 shrink-0 text-xs">
            The server may still have received the last request.
          </p>
        )}
      </div>
      {selected === undefined || !entries[selected] ? (
        list
      ) : (
        <SplitView
          label="Resize the list and the details"
          first={list}
          second={<RunEntryDetail key={selected} report={report} index={selected} />}
        />
      )}
    </div>
  );
}
