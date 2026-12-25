import { lazy, Suspense } from 'react';
import { useThemeMode } from '@host/renderer/uiState';
import { readPipelineText } from '@ext/dialect-mongodb/shared/pipelineText';

const SqlEditor = lazy(() =>
  import('@host/renderer/sqlEditor').then(module => ({ default: module.SqlEditor }))
);

/** The editor marks one mistake. At module scope, because it must stay the same function. */
function findPipelineProblem(text: string) {
  const read = readPipelineText(text, [], () => '');
  return read.ok ? read.problems[0] : read.problem;
}

export function PipelineTextPane({
  text,
  onChange
}: {
  readonly text: string;
  readonly onChange: (text: string) => void;
}) {
  const theme = useThemeMode();
  return (
    <div data-testid="mongo-pipeline-text" className="h-full min-h-0">
      <Suspense fallback={null}>
        <SqlEditor
          value={text}
          onChange={onChange}
          theme={theme}
          language="mongo"
          autoClosingBrackets="always"
          autoClosingQuotes="always"
          findProblem={findPipelineProblem}
          e2eHandle="e2eDslEditor"
        />
      </Suspense>
    </div>
  );
}
