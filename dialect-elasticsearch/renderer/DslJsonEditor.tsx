import { lazy, Suspense } from 'react';
import type { QueryModeEditorProps } from '@host/renderer/dialects';

const SqlEditor = lazy(() =>
  import('@host/renderer/sqlEditor').then(m => ({ default: m.SqlEditor }))
);

/**
 * Query DSL editor wrapper delegating Monaco lifecycle to the host `SqlEditor`
 * with DSL-specific typing options and e2e handle (`window.e2eDslEditor`).
 */
export function DslJsonEditor(props: QueryModeEditorProps) {
  return (
    <Suspense fallback={null}>
      <SqlEditor
        {...props}
        language="es-dsl"
        autoClosingBrackets="always"
        autoClosingQuotes="always"
        quickSuggestions={{ other: true, comments: false, strings: true }}
        closeSuggestOnSpace={false}
        e2eHandle="e2eDslEditor"
      />
    </Suspense>
  );
}
