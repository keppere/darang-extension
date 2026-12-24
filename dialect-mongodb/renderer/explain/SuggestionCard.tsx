import { useState } from 'react';
import { ListOrdered } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { MongoCreateIndexResult } from '@ext/dialect-mongodb/shared/indexOps';
import type { IndexSuggestion } from '@ext/dialect-mongodb/shared/indexSuggestion';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoCollectionRef } from '../collectionTabs';
import { NewIndexDialog } from '../indexes/NewIndexDialog';
import { PlanSection } from './PlanSection';
import { KEY_REASONS } from './planText';
import type { SuggestionReading } from './useIndexSuggestion';

const TITLE = 'Index for this query';

type SuggestedIndex = Extract<IndexSuggestion, { kind: 'index' }>;

export function SuggestionCard({
  target,
  reading,
  isConnected,
  onCreated
}: {
  /** Absent for a pipeline that reads no collection. */
  readonly target?: MongoCollectionRef;
  readonly reading: SuggestionReading;
  readonly isConnected: boolean;
  readonly onCreated: (result: MongoCreateIndexResult) => void;
}) {
  if (reading.kind === 'loading') {
    if (!isConnected) return null;
    return (
      <PlanSection testId="mongo-explain-suggestion" title={TITLE}>
        <p className="text-text-secondary m-0">Reading the indexes of the collection…</p>
      </PlanSection>
    );
  }
  if (reading.kind === 'failed') {
    return (
      <PlanSection testId="mongo-explain-suggestion" title={TITLE}>
        <p className="text-text-secondary m-0 wrap-anywhere">
          No index is suggested, because the ones that are there could not be read:{' '}
          {reading.message}
        </p>
      </PlanSection>
    );
  }
  const { suggestion, createRefusal } = reading;
  if (suggestion.kind === 'none' || !target) {
    return (
      <PlanSection testId="mongo-explain-suggestion" title={TITLE}>
        <p className="text-text-secondary m-0 wrap-anywhere">
          {suggestion.kind === 'none' ? suggestion.reason : 'This query reads no collection.'}
        </p>
      </PlanSection>
    );
  }
  return (
    <SuggestedIndexCard
      target={target}
      suggestion={suggestion}
      refusal={isConnected ? createRefusal : 'Not connected'}
      onCreated={onCreated}
    />
  );
}

function SuggestedIndexCard({
  target,
  suggestion,
  refusal,
  onCreated
}: {
  readonly target: MongoCollectionRef;
  readonly suggestion: SuggestedIndex;
  readonly refusal: string | undefined;
  readonly onCreated: (result: MongoCreateIndexResult) => void;
}) {
  const [isCreating, setIsCreating] = useState(false);
  const { keys, leftOut, collationEjson, name } = suggestion;
  const collation = collationEjson && shellText(readEjson(collationEjson));
  return (
    <PlanSection testId="mongo-explain-suggestion" title={TITLE}>
      <ol className="m-0 flex list-decimal flex-col gap-1 pl-5" aria-label="Keys, in this order">
        {keys.map(({ field, kind, role }) => (
          <li key={field} data-testid="mongo-explain-key" data-field={field} data-kind={kind}>
            <span className="text-text-primary font-mono font-semibold wrap-anywhere">{field}</span>{' '}
            <span className="text-text-primary">{kind === 'asc' ? 'ascending' : 'descending'}</span>
            <span className="text-text-secondary">: {KEY_REASONS[role]}</span>
          </li>
        ))}
      </ol>
      {collation && (
        <p className="text-text-secondary m-0">
          With the collation of the query, <span className="font-mono">{collation}</span>. Without
          it the query could not use the index for texts.
        </p>
      )}
      {leftOut.length > 0 && (
        <div data-testid="mongo-explain-left-out" className="text-text-secondary">
          <p className="m-0">The index does nothing for:</p>
          <ul className="m-0 list-disc pl-5">
            {leftOut.map(({ part, reason }, at) => (
              <li key={at}>
                <span className="font-mono">{part}</span> {reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-text-secondary m-0">
        An index takes space and makes each write a little slower.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          data-testid="mongo-explain-create-index"
          disabled={refusal !== undefined}
          onClick={() => setIsCreating(true)}
        >
          <ListOrdered size={13} aria-hidden="true" />
          Create index for this query…
        </Button>
        {refusal && <span className="text-text-secondary">{refusal}</span>}
      </div>
      {isCreating && (
        <NewIndexDialog
          target={target}
          start={{ keys, name, collation }}
          onClose={() => setIsCreating(false)}
          onCreated={result => {
            setIsCreating(false);
            onCreated(result);
          }}
        />
      )}
    </PlanSection>
  );
}
