import { useMemo, useState, type Dispatch, type KeyboardEvent } from 'react';
import { Play, SlidersHorizontal, Square, Undo2 } from 'lucide-react';
import { Button, Input } from '@host/renderer/ui';
import { problemExcerpt } from '@ext/dialect-mongodb/shared/mongoFilterText';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoCollectionRef } from '../collectionTabs';
import { CompletionList } from '../completion/CompletionList';
import { useQueryCompletion, type CompletionSource } from '../completion/useQueryCompletion';
import { useCollectionSchema } from '../schema/useCollectionSchema';
import type { DocumentsAction, DocumentsState, QueryField } from './documentsState';

const COMPLETED: Readonly<Record<QueryField, CompletionSource['completed'] | undefined>> = {
  filter: 'filter',
  projection: 'fields',
  sort: 'fields',
  collation: undefined
};

const OPTION_FIELDS: readonly { field: QueryField; label: string; placeholder: string }[] = [
  { field: 'projection', label: 'Projection', placeholder: '{ name: 1, total: 1 }' },
  { field: 'sort', label: 'Sort', placeholder: '{ createdAt: -1 }' },
  { field: 'collation', label: 'Collation', placeholder: '{ locale: "en", strength: 2 }' }
];

const MAX_ROWS = 8;

interface QueryTextProps {
  readonly field: QueryField;
  readonly label: string;
  readonly placeholder: string;
  readonly text: string;
  readonly problem?: MongoScriptProblem;
  readonly showsLabel?: boolean;
  /** Absent where no field can be named. */
  readonly completion?: CompletionSource;
  readonly onChange: (text: string) => void;
  readonly onRun: () => void;
}

function QueryText({
  field,
  label,
  placeholder,
  text,
  problem,
  showsLabel,
  completion,
  onChange,
  onRun
}: QueryTextProps) {
  const problemId = `mongo-query-${field}-problem`;
  const { listId, items, chosen, accept, close, takesKey, fieldProps } = useQueryCompletion(
    text,
    onChange,
    completion
  );
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (takesKey(event)) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    close();
    onRun();
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="relative">
        <Input
          {...fieldProps}
          multiline
          rows={Math.min(MAX_ROWS, text.split('\n').length)}
          size="sm"
          label={showsLabel ? label : undefined}
          aria-label={label}
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? problemId : undefined}
          data-testid={`mongo-query-${field}`}
          value={text}
          placeholder={placeholder}
          spellCheck={false}
          className={`resize-none font-mono ${problem ? 'border-error' : ''}`}
          onKeyDown={handleKeyDown}
        />
        {items.length > 0 && (
          <CompletionList id={listId} items={items} chosen={chosen} onAccept={accept} />
        )}
      </div>
      {problem && <QueryProblem id={problemId} text={text} problem={problem} />}
    </div>
  );
}

function QueryProblem({
  id,
  text,
  problem
}: {
  readonly id: string;
  readonly text: string;
  readonly problem: MongoScriptProblem;
}) {
  const { before, fault, after } = problemExcerpt(text, problem);
  return (
    <div id={id} role="alert" data-testid="mongo-query-problem" className="text-error text-xs">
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

export interface MongoFilterBarProps {
  readonly target: MongoCollectionRef;
  readonly state: Pick<DocumentsState, 'draft' | 'problems' | 'showsOptions'>;
  readonly isLoading: boolean;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
}

export function MongoFilterBar({
  target,
  state,
  isLoading,
  isConnected,
  dispatch
}: MongoFilterBarProps) {
  const { draft, problems, showsOptions } = state;
  // The names of the fields are read when someone starts to write a query, not for every collection that opens.
  const [hasBeenUsed, setHasBeenUsed] = useState(false);
  const { analysis } = useCollectionSchema(target, 'small', hasBeenUsed);
  const paths = useMemo(() => (analysis ? queryPaths(analysis.schema) : []), [analysis]);
  const optionsInUse = OPTION_FIELDS.filter(({ field }) => draft[field].trim() !== '').length;
  const isBlank = optionsInUse === 0 && draft.filter === '';
  const run = () => {
    if (isConnected) dispatch({ type: 'run' });
  };
  const textProps = (field: QueryField) => {
    const completed = COMPLETED[field];
    return {
      field,
      text: draft[field],
      problem: problems[field],
      completion: completed && { completed, paths },
      onChange: (text: string) => dispatch({ type: 'edit', field, text }),
      onRun: run
    };
  };
  return (
    <div
      className="border-border-subtle flex flex-col gap-2 border-b p-2"
      onFocus={() => setHasBeenUsed(true)}
    >
      <div className="flex items-start gap-1.5">
        <QueryText {...textProps('filter')} label="Filter" placeholder='{ status: "open" }' />
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-query-options"
          aria-expanded={showsOptions}
          onClick={() => dispatch({ type: 'toggleOptions' })}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          Options{optionsInUse > 0 && ` (${optionsInUse})`}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-query-reset"
          disabled={!isConnected || isBlank}
          onClick={() => dispatch({ type: 'reset' })}
        >
          <Undo2 size={13} aria-hidden="true" />
          Reset
        </Button>
        {isLoading ? (
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-query-stop"
            onClick={() => dispatch({ type: 'stop' })}
          >
            <Square size={13} aria-hidden="true" />
            Stop
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-query-run"
            disabled={!isConnected}
            onClick={run}
          >
            <Play size={13} aria-hidden="true" />
            Find
          </Button>
        )}
      </div>
      {showsOptions && (
        <div className="flex flex-wrap items-start gap-2" data-testid="mongo-query-option-fields">
          {OPTION_FIELDS.map(({ field, label, placeholder }) => (
            <QueryText
              key={field}
              {...textProps(field)}
              label={label}
              placeholder={placeholder}
              showsLabel
            />
          ))}
        </div>
      )}
    </div>
  );
}
