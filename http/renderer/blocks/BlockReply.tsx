import { formatBytesKB } from '@host/renderer/platform';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import { totalTimeOf, type HttpReply } from '@ext/http/shared/send.types';
import type { SendResult } from '../request/sends.store';
import { BodyPanel } from '../response/body/BodyPanel';
import { checksLabelOf } from '../response/checksLabel';
import { Failure, Problems, ScriptsNotAllowed } from '../response/NoReply';
import { Notice } from '../response/Notice';
import {
  bodyProblemText,
  certificateProblemText,
  formatDuration,
  statusColor
} from '../response/replyTexts';

function Reply({ reply }: { reply: HttpReply }) {
  const { status, statusText, hops, body, tls, stoppedRedirect, scripts = [] } = reply;
  const checksLabel = checksLabelOf(reply);
  return (
    <>
      <div
        className="border-border-subtle flex shrink-0 flex-wrap items-center gap-3 border-b px-3 py-1.5 text-xs"
        data-testid="http-block-status"
      >
        <span className={`font-semibold ${statusColor(status)}`}>
          {status} {statusText}
        </span>
        <span className="text-text-secondary" title="Time, redirects included">
          {formatDuration(totalTimeOf(hops))}
        </span>
        <span className="text-text-secondary" title="Size of the body">
          {formatBytesKB(body.size)}
        </span>
        {checksLabel !== undefined && <span className="text-text-secondary">{checksLabel}</span>}
      </div>
      {tls?.problem !== undefined && <Notice>{certificateProblemText(tls.problem)}</Notice>}
      {stoppedRedirect && <Notice>{redirectStopText(stoppedRedirect)}</Notice>}
      {body.problem && <Notice>{bodyProblemText(body.problem)}</Notice>}
      {scripts.map(
        ({ phase, failure }) =>
          failure && <Notice key={phase}>{`A script failed: ${failure.message}`}</Notice>
      )}
      <BodyPanel key={reply.replyId} reply={reply} />
    </>
  );
}

/** What a block's last send brought. */
export function BlockReply({ result, onSend }: { result: SendResult; onSend: () => void }) {
  switch (result.kind) {
    case 'reply':
      return <Reply reply={result.reply} />;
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
