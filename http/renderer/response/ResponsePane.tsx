import { useEffect, useState } from 'react';
import { FileDown } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import type { RequestProblem } from '@ext/http/shared/send.types';
import { useRequestSend, type RequestRef, type RequestSend } from '../request/sends.store';
import { HopList } from './DetailsPanel';
import { ReplyView } from './ReplyView';
import { failureHint, formatDuration, PROBLEM_PLACES } from './replyTexts';

const TICK_MS = 100;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden>{formatDuration(Math.max(0, now - since))}</span>;
}

function Failure({
  message,
  hops
}: {
  message: string;
  hops: Parameters<typeof HopList>[0]['hops'];
}) {
  const hint = failureHint(message);
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-response-failed">
      <div role="alert" className="px-3 py-4 text-xs">
        <p className="text-status-error font-semibold">No reply came</p>
        <p className="text-text-primary mt-1 break-words">{message}</p>
        {hint !== undefined && <p className="text-text-secondary mt-1">{hint}</p>}
      </div>
      <HopList hops={hops} />
    </div>
  );
}

function Problems({ problems }: { problems: readonly RequestProblem[] }) {
  return (
    <div
      role="alert"
      className="overflow-auto px-3 py-4 text-xs"
      data-testid="http-response-problems"
    >
      <p className="text-text-primary font-semibold">Nothing was sent. Fix this first:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {problems.map((problem, i) => (
          <li key={i}>
            <span className="text-text-secondary">{PROBLEM_PLACES[problem.place]}: </span>
            <span className="text-text-primary">{fillProblemText(problem)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface EndedProps {
  requestRef: RequestRef;
  ended: NonNullable<RequestSend['ended']>;
}

function Ended({ requestRef, ended: { result, environmentId } }: EndedProps) {
  switch (result.kind) {
    case 'reply':
      return (
        <ReplyView reply={result.reply} environmentId={environmentId} requestRef={requestRef} />
      );
    case 'failed':
      return <Failure message={result.message} hops={result.hops} />;
    case 'problems':
      return <Problems problems={result.problems} />;
    default:
      return result satisfies never;
  }
}

interface ResponsePaneProps {
  requestRef: RequestRef;
  /** Sends the request, and writes the reply to a file. */
  onDownload: () => void;
}

/** What the last send of a request brought. It stays, dimmed, while the next one runs. */
export function ResponsePane({ requestRef, onDownload }: ResponsePaneProps) {
  const { running, ended } = useRequestSend(requestRef);
  return (
    <section
      aria-label="Reply"
      aria-busy={running !== undefined}
      data-testid="http-response-pane"
      className="border-border-subtle flex min-h-0 min-w-0 flex-1 flex-col border-t"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 text-xs">
        <h2 className="text-text-secondary font-semibold">Reply</h2>
        {running ? (
          <span role="status" className="text-text-secondary" data-testid="http-response-sending">
            {running.ask ? 'Waiting for your answer' : 'Sending…'}{' '}
            <Elapsed since={running.startedAt} />
          </span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            icon={<FileDown size={13} />}
            title="Choose a file first, and write the body straight to it, whatever its size"
            data-testid="http-send-download"
            onClick={onDownload}
          >
            Send and download
          </Button>
        )}
      </div>
      {ended ? (
        <div
          className={`flex min-h-0 flex-1 flex-col ${running ? 'opacity-50' : ''}`}
          data-testid="http-response-last"
        >
          <Ended requestRef={requestRef} ended={ended} />
        </div>
      ) : (
        !running && (
          <p className="text-text-muted p-6 text-center text-xs">
            Send the request to see its reply here.
          </p>
        )
      )}
    </section>
  );
}
