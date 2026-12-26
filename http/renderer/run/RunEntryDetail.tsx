import { useEffect, useState } from 'react';
import type { HttpReply } from '@ext/http/shared/send.types';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '../http.api';
import { ChecksPanel } from '../response/ChecksPanel';
import { ReplyView } from '../response/ReplyView';
import { failureHint } from '../response/replyTexts';
import type { RunReport } from './runs.store';
import { failureText } from './runTexts';

interface Loaded {
  key: string;
  reply?: HttpReply;
  error?: string;
}

/** The reply main kept of a failed request. */
function useKeptReply(runId: string, entry: number, hasReply: boolean): Omit<Loaded, 'key'> {
  const key = `${runId}/${entry}`;
  const [loaded, setLoaded] = useState<Loaded>();
  useEffect(() => {
    if (!hasReply) return;
    let isWanted = true;
    httpApi.readRunReply(runId, entry).then(
      reply => isWanted && setLoaded({ key, reply }),
      (err: unknown) => isWanted && setLoaded({ key, error: errorMessage(err) })
    );
    return () => {
      isWanted = false;
    };
  }, [runId, entry, key, hasReply]);
  return hasReply && loaded?.key === key ? loaded : {};
}

/** One request of a report: why it failed, and its reply when that was kept. */
export function RunEntryDetail({ report, index }: { report: RunReport; index: number }) {
  const { runId, info, isGone } = report;
  const entry = report.entries[index];
  const { failure, notes = [], status } = entry;
  const hasReply = failure?.hasReply === true && !isGone;
  const { reply, error } = useKeptReply(runId, index, hasReply);
  const request = info.requests[entry.request];
  const hint = failure?.kind === 'no-reply' ? failureHint(failure.message ?? '') : undefined;
  return (
    <section
      aria-label={`${request.name}, iteration ${entry.iteration}`}
      data-testid="http-run-detail"
      className="flex min-h-0 flex-1 flex-col overflow-auto"
    >
      <div className="flex shrink-0 flex-col gap-1 px-3 py-2 text-xs">
        <p className="text-text-primary m-0 font-semibold">
          {failure ? failureText(entry) : `Passed${status === undefined ? '' : ` with ${status}`}`}
        </p>
        {request.environment && (
          <p className="text-text-secondary m-0">
            Sent with the environment {request.environment.name}.
          </p>
        )}
        {hint !== undefined && <p className="text-text-secondary m-0">{hint}</p>}
        {failure?.url !== undefined && (
          <p className="text-text-secondary m-0 font-mono break-all">{failure.url}</p>
        )}
        {notes.map(note => (
          <p key={note} className="text-status-warning m-0">
            {note}
          </p>
        ))}
        {failure?.isCut && (
          <p className="text-text-muted m-0">
            The report holds the details of earlier failures only: there were too many.
          </p>
        )}
        {failure && status !== undefined && !failure.hasReply && !failure.isCut && (
          <p className="text-text-muted m-0">
            The reply was not kept. A run keeps those of its first failures, up to 10 MB each.
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="text-status-error m-0">
            {error}
          </p>
        )}
      </div>
      {reply ? (
        <ReplyView
          key={reply.replyId}
          reply={reply}
          environmentId={request.environment?.id ?? info.environmentId}
          requestRef={{ collectionId: info.collectionId, requestId: request.id }}
        />
      ) : (
        failure?.checks && <ChecksPanel checks={failure.checks} />
      )}
    </section>
  );
}
