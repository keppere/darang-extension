import { useState } from 'react';
import { SegmentedControl } from '@host/renderer/ui';
import { formatBytesKB } from '@host/renderer/platform';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import { totalTimeOf, type HttpReply } from '@ext/http/shared/send.types';
import { BodyPanel } from './body/BodyPanel';
import { CookiesPanel } from './CookiesPanel';
import { DetailsPanel } from './DetailsPanel';
import { HeadersPanel } from './HeadersPanel';
import { Notice } from './Notice';
import { bodyProblemText, certificateProblemText, formatDuration, statusColor } from './replyTexts';

type Panel = 'body' | 'headers' | 'cookies' | 'details';

interface ReplyViewProps {
  reply: HttpReply;
  environmentId?: string;
}

export function ReplyView({ reply, environmentId }: ReplyViewProps) {
  const [panel, setPanel] = useState<Panel>('body');
  const {
    replyId,
    status,
    statusText,
    headers,
    hops,
    body,
    tls,
    stoppedRedirect,
    isSignInRefused
  } = reply;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="http-response">
      <div className="border-border-subtle flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-1.5">
        <SegmentedControl
          size="sm"
          ariaLabel="Part of the reply"
          value={panel}
          onChange={setPanel}
          options={[
            { value: 'body', label: 'Body' },
            { value: 'headers', label: `Headers (${headers.length})` },
            { value: 'cookies', label: 'Cookies' },
            { value: 'details', label: 'Details' }
          ]}
        />
        <div className="ml-auto flex items-center gap-3 text-xs" data-testid="http-response-status">
          <span className={`font-semibold ${statusColor(status)}`}>
            {status} {statusText}
          </span>
          <span className="text-text-secondary" title="Time, redirects included">
            {formatDuration(totalTimeOf(hops))}
          </span>
          <span className="text-text-secondary" title="Size of the body">
            {formatBytesKB(body.size)}
          </span>
        </div>
      </div>
      {tls?.problem !== undefined && <Notice>{certificateProblemText(tls.problem)}</Notice>}
      {stoppedRedirect && <Notice>{redirectStopText(stoppedRedirect)}</Notice>}
      {isSignInRefused && (
        <Notice>
          The server did not accept the sign-in, which can end before its time. Sign in again under
          Sign-in.
        </Notice>
      )}
      {body.problem && <Notice>{bodyProblemText(body.problem)}</Notice>}
      {panel === 'body' && <BodyPanel reply={reply} />}
      {panel === 'headers' && <HeadersPanel key={replyId} headers={headers} />}
      {panel === 'cookies' && <CookiesPanel key={replyId} environmentId={environmentId} />}
      {panel === 'details' && <DetailsPanel reply={reply} />}
    </div>
  );
}
