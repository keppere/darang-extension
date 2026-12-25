import { useState } from 'react';
import { SegmentedControl } from '@host/renderer/ui';
import { formatBytesKB } from '@host/renderer/platform';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import { totalTimeOf, type HttpReply } from '@ext/http/shared/send.types';
import { SaveExampleButton } from '../request/examples/SaveExampleButton';
import type { RequestRef } from '../request/sends.store';
import { BodyPanel } from './body/BodyPanel';
import { ChecksPanel } from './ChecksPanel';
import { checksLabelOf } from './checksLabel';
import { CookiesPanel } from './CookiesPanel';
import { DetailsPanel } from './DetailsPanel';
import { HeadersPanel } from './HeadersPanel';
import { Notice } from './Notice';
import { scriptsLabelOf } from './scriptsLabel';
import { ScriptsPanel } from './ScriptsPanel';
import { bodyProblemText, certificateProblemText, formatDuration, statusColor } from './replyTexts';

type Panel = 'body' | 'checks' | 'scripts' | 'headers' | 'cookies' | 'details';

interface ReplyViewProps {
  reply: HttpReply;
  environmentId?: string;
  requestRef: RequestRef;
}

export function ReplyView({ reply, environmentId, requestRef }: ReplyViewProps) {
  const [chosen, setPanel] = useState<Panel>('body');
  const checksLabel = checksLabelOf(reply);
  const { scripts = [] } = reply;
  const scriptsLabel = scriptsLabelOf(scripts);
  const isGone =
    (chosen === 'checks' && checksLabel === undefined) ||
    (chosen === 'scripts' && scriptsLabel === undefined);
  const panel = isGone ? 'body' : chosen;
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
            ...(checksLabel === undefined
              ? []
              : [{ value: 'checks' as const, label: checksLabel }]),
            ...(scriptsLabel === undefined
              ? []
              : [{ value: 'scripts' as const, label: scriptsLabel }]),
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
          <SaveExampleButton requestRef={requestRef} reply={reply} />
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
      {panel === 'checks' && <ChecksPanel checks={reply.checks} captured={reply.captured} />}
      {panel === 'scripts' && <ScriptsPanel scripts={scripts} />}
      {panel === 'headers' && <HeadersPanel key={replyId} headers={headers} />}
      {panel === 'cookies' && <CookiesPanel key={replyId} environmentId={environmentId} />}
      {panel === 'details' && <DetailsPanel reply={reply} />}
    </div>
  );
}
