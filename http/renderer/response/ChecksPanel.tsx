import type { ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import type { HttpCaptureResult, HttpCheckResult } from '@ext/http/shared/send.types';

interface ResultProps {
  isGood: boolean;
  /** Read out before the text. */
  word: string;
  testId: string;
  children: ReactNode;
}

function Result({ isGood, word, testId, children }: ResultProps) {
  const Icon = isGood ? Check : X;
  return (
    <li
      className="border-border-subtle flex items-start gap-2 border-b px-3 py-1.5 text-xs"
      data-testid={testId}
    >
      <span
        role="img"
        aria-label={word}
        title={word}
        className={`mt-0.5 shrink-0 ${isGood ? 'text-status-success' : 'text-status-error'}`}
      >
        <Icon size={13} aria-hidden />
      </span>
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </li>
  );
}

function CheckResult({ result }: { result: HttpCheckResult }) {
  const { subject, demand, isPassed, actual, problem } = result;
  return (
    <Result isGood={isPassed} word={isPassed ? 'Passed' : 'Failed'} testId="http-check-result">
      <span className="font-mono">{subject}</span> {demand}
      {!isPassed && (
        <div className="text-text-secondary">
          {problem ?? (
            <>
              It was <span className="font-mono">{actual === '' ? '(empty)' : actual}</span>
            </>
          )}
        </div>
      )}
    </Result>
  );
}

interface ChecksPanelProps {
  checks?: readonly HttpCheckResult[];
  captured?: readonly HttpCaptureResult[];
}

/** How the reply did, and which of its values were saved. */
export function ChecksPanel({ checks = [], captured = [] }: ChecksPanelProps) {
  const failed = checks.filter(({ isPassed }) => !isPassed).length;
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-checks">
      {checks.length > 0 && (
        <>
          <p className="text-text-secondary m-0 px-3 py-1.5 text-xs font-semibold">
            {checks.length - failed} passed, {failed} failed
          </p>
          <ul aria-label="Checks" className="m-0 list-none p-0">
            {checks.map(result => (
              <CheckResult key={result.id} result={result} />
            ))}
          </ul>
        </>
      )}
      {captured.length > 0 && (
        <>
          <p className="text-text-secondary m-0 px-3 py-1.5 text-xs font-semibold">
            Captured values
          </p>
          <ul aria-label="Captured values" className="m-0 list-none p-0">
            {captured.map(({ id, variable, problem }) => (
              <Result
                key={id}
                isGood={problem === undefined}
                word={problem === undefined ? 'Saved' : 'Not saved'}
                testId="http-capture-result"
              >
                <span className="font-mono">{variable || '(no name)'}</span>
                {problem === undefined ? (
                  <span className="text-text-secondary"> was saved for later requests.</span>
                ) : (
                  <div className="text-text-secondary">{problem}</div>
                )}
              </Result>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
