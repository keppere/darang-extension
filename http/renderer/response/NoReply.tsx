import { fillProblemText } from '@ext/http/shared/fillProblemText';
import type { HttpHop, HttpScriptReport, RequestProblem } from '@ext/http/shared/send.types';
import { Button } from '@host/renderer/ui';
import { HopList } from './DetailsPanel';
import { failureHint, PROBLEM_PLACES } from './replyTexts';
import { ScriptsPanel } from './ScriptsPanel';

interface FailureProps {
  message: string;
  hops: HttpHop[];
  /** Of the scripts that ran. */
  scripts?: readonly HttpScriptReport[];
  isUnsent?: true;
}

export function Failure({ message, hops, scripts = [], isUnsent }: FailureProps) {
  const hint = failureHint(message);
  // What was not sent is not listed as sent. After a redirect, the earlier requests were.
  const isBlocked = hops.length === 1 && message.startsWith('Nothing was sent');
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-response-failed">
      <div role="alert" className="px-3 py-4 text-xs">
        <p className="text-status-error font-semibold">
          {isUnsent || isBlocked ? 'Nothing was sent' : 'No reply came'}
        </p>
        <p className="text-text-primary mt-1 break-words">{message}</p>
        {hint !== undefined && <p className="text-text-secondary mt-1">{hint}</p>}
      </div>
      {!isBlocked && <HopList hops={hops} />}
      {scripts.length > 0 && <ScriptsPanel scripts={scripts} />}
    </div>
  );
}

/** Nothing was sent, for a script nobody allowed here. Sending again shows the script first. */
export function ScriptsNotAllowed({ onSend }: { onSend: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 overflow-auto px-3 py-4 text-xs"
      data-testid="http-response-scripts-not-allowed"
    >
      <p className="text-text-primary m-0">
        Nothing was sent. The request has a script that is not allowed on this device yet.
      </p>
      <Button size="sm" onClick={onSend}>
        Read the scripts and send…
      </Button>
    </div>
  );
}

export function Problems({ problems }: { problems: readonly RequestProblem[] }) {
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
