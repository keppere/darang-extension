import { useEffect, useState } from 'react';
import { FileDown } from 'lucide-react';
import { Button } from '@host/renderer/ui';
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
      return <Failure message={result.message} hops={result.hops} scripts={result.scripts} />;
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
  /** Sends the request, and writes the reply to a file. */
  onDownload: () => void;
}

/** What the last send of a request brought. It stays, dimmed, while the next one runs. */
export function ResponsePane({ requestRef, isSocket, onSend, onDownload }: ResponsePaneProps) {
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
            {running.ask
              ? 'Waiting for your answer'
              : running.live
                ? LIVE_TEXTS[running.live.kind]
                : running.askingDatabase !== undefined
                  ? `Answered with ${running.askingDatabase}. Asking the database…`
                  : isSocket
                    ? 'Connecting…'
                    : 'Sending…'}{' '}
            {running.live?.protocol !== undefined && `with ${running.live.protocol} `}
            <Elapsed since={running.startedAt} />
          </span>
        ) : isSocket ? null : (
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
