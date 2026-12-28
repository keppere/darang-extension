import type { ReactNode } from 'react';
import { ListOrdered } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { indexKeysText } from '@ext/dialect-mongodb/shared/indexChanges';
import type { IndexSuggestion } from '@ext/dialect-mongodb/shared/indexSuggestion';
import type { SuggestionReading } from './useIndexSuggestion';

export type SuggestedIndex = Extract<IndexSuggestion, { kind: 'index' }>;

/** Which index would help the query, or why none is suggested. Its reasons and its form are in the drawer. */
export function SuggestionLine({
  hasCollection,
  reading,
  isConnected,
  isOpen,
  onOpen
}: {
  /** False for a pipeline that reads no collection. */
  readonly hasCollection: boolean;
  readonly reading: SuggestionReading;
  readonly isConnected: boolean;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}) {
  if (reading.kind === 'loading') {
    return isConnected ? <Line>Reading the indexes of the collection…</Line> : null;
  }
  if (reading.kind === 'failed') {
    return (
      <Line>
        No index is suggested, because the ones that are there could not be read: {reading.message}
      </Line>
    );
  }
  const { suggestion, createRefusal } = reading;
  if (suggestion.kind === 'none') return <Line>{suggestion.reason}</Line>;
  if (!hasCollection) return <Line>This query reads no collection.</Line>;
  const refusal = isConnected ? createRefusal : 'Not connected';
  return (
    <Line
      action={
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-explain-create-index"
          aria-expanded={isOpen}
          disabled={refusal !== undefined}
          title={refusal}
          onClick={onOpen}
        >
          <ListOrdered size={13} aria-hidden="true" />
          Create Index…
        </Button>
      }
    >
      Suggested:{' '}
      <code className="text-text-primary font-mono">{indexKeysText(suggestion.keys)}</code>
      {refusal && <span> {refusal}</span>}
    </Line>
  );
}

function Line({ children, action }: { readonly children: ReactNode; readonly action?: ReactNode }) {
  return (
    <section
      data-testid="mongo-explain-suggestion"
      aria-label="Index for this query"
      className="border-border-subtle text-text-secondary flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs"
    >
      <span className="text-text-primary font-medium">Index for this query</span>
      <span className="min-w-0 wrap-anywhere">{children}</span>
      {action}
    </section>
  );
}
