import { fillProblemText } from '@ext/http/shared/fillProblemText';
import type { HttpHop, RequestProblem } from '@ext/http/shared/send.types';
import { HopList } from './DetailsPanel';
import { failureHint, PROBLEM_PLACES } from './replyTexts';

export function Failure({ message, hops }: { message: string; hops: HttpHop[] }) {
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
