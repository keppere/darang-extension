import { useEffect, useState } from 'react';
import { useRequestSend, type RequestRef, type RequestSend } from '../request/sends.store';
import { LiveLogView } from '../live/LiveLogView';
import { Failure, Problems, ScriptsNotAllowed } from './NoReply';
import { ReplyView } from './ReplyView';
import { formatDuration } from './replyTexts';

const TICK_MS = 100;
const LIVE_TEXTS = { socket: 'Connected', stream: 'Receiving events' } as const;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden>{formatDuration(Math.max(0, now - since))}</span>;
}

function sendingText(running: NonNullable<RequestSend['running']>, isSocket: boolean): string {
  if (running.ask) return 'Waiting for your answer';
  if (running.live) return LIVE_TEXTS[running.live.kind];
  if (running.askingDatabase !== undefined)
    return `Answered with ${running.askingDatabase}. Asking the database…`;
  return isSocket ? 'Connecting…' : 'Sending…';
}

interface EndedProps {
  requestRef: RequestRef;
  onSend: () => void;
  ended: NonNullable<RequestSend['ended']>;
}

function Ended({ requestRef, onSend, ended: { result, environmentId } }: EndedProps) {
  switch (result.kind) {
    case 'reply':
      return (
        <ReplyView reply={result.reply} environmentId={environmentId} requestRef={requestRef} />
      );
    case 'failed':
      return <Failure {...result} />;
    case 'problems':
      return <Problems problems={result.problems} />;
    case 'scripts-not-allowed':
      return <ScriptsNotAllowed onSend={onSend} />;
    default:
      return result satisfies never;
  }
}

interface ResponsePaneProps {
  requestRef: RequestRef;
  isSocket: boolean;
  onSend: () => void;
}

/** What the last send of a request brought. It stays, dimmed, while the next one runs. */
export function ResponsePane({ requestRef, isSocket, onSend }: ResponsePaneProps) {
  const { running, ended } = useRequestSend(requestRef);
  return (
    <section
      aria-label="Reply"
      aria-busy={running !== undefined}
      data-testid="http-response-pane"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {running && (
        <span
          role="status"
          // Over the last reply, which would jump if this took a row of its own for the time of a send.
          className={`text-text-secondary text-xs ${running.live ? 'shrink-0 px-3 py-1.5' : 'bg-bg-elevated border-border-subtle absolute top-1 left-1/2 z-10 -translate-x-1/2 rounded-md border px-2.5 py-1 whitespace-nowrap'}`}
          data-testid="http-response-sending"
        >
          {sendingText(running, isSocket)}{' '}
          {running.live?.protocol !== undefined && `with ${running.live.protocol} `}
          <Elapsed since={running.startedAt} />
        </span>
      )}
      {running?.live ? (
        <LiveLogView
          key={running.live.liveId}
          liveId={running.live.liveId}
          nextId={running.live.nextId}
        />
      ) : ended ? (
        <div
          className={`flex min-h-0 flex-1 flex-col ${running ? 'opacity-50' : ''}`}
          data-testid="http-response-last"
        >
          <Ended requestRef={requestRef} onSend={onSend} ended={ended} />
        </div>
      ) : (
        !running && (
          <p className="text-text-muted p-6 text-center text-xs">
            {isSocket
              ? 'Connect to see the messages here.'
              : 'Send the request to see its reply here.'}
          </p>
        )
      )}
    </section>
  );
}
