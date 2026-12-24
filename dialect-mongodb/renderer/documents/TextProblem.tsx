import { problemExcerpt } from '@ext/dialect-mongodb/shared/mongoFilterText';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';

/** What is wrong with a text in shell syntax, and where. */
export function TextProblem({
  id,
  testId,
  text,
  problem
}: {
  readonly id: string;
  readonly testId: string;
  readonly text: string;
  readonly problem: MongoScriptProblem;
}) {
  const { before, fault, after } = problemExcerpt(text, problem);
  return (
    <div id={id} role="alert" data-testid={testId} className="text-error text-xs">
      <div>
        Line {problem.line}, column {problem.column}: {problem.message}
      </div>
      <code className="text-text-secondary block overflow-hidden font-mono whitespace-pre">
        {before}
        <span className="bg-error-subtle text-error underline decoration-wavy">{fault}</span>
        {after}
      </code>
    </div>
  );
}
