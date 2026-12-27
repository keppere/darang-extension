import { useMemo, useState, type Dispatch, type ReactNode } from 'react';
import { MoreVertical, Play, Plus, SlidersHorizontal, Square, X } from 'lucide-react';
import { Button, type MenuItem } from '@host/renderer/ui';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoCollectionRef } from '../collectionTabs';
import { QueryInput } from '../completion/QueryInput';
import type { CompletionSource } from '../completion/useQueryCompletion';
import { openExplainTab } from '../explain/explainTabKind';
import { useCollectionSchema } from '../schema/useCollectionSchema';
import {
  draftQuery,
  type DocumentsAction,
  type DocumentsState,
  type QueryField
} from './documentsState';
import { PopupMenuButton } from '../table/PopupChoice';
import { runQuery } from './runQuery';
import { TextProblem } from './TextProblem';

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
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <QueryInput
        text={text}
        maxRows={MAX_ROWS}
        label={label}
        showsLabel={showsLabel}
        placeholder={placeholder}
        testId={`mongo-query-${field}`}
        problemId={problem && problemId}
        completion={completion}
        onChange={onChange}
        onEnter={onRun}
      />
      {problem && (
        <TextProblem id={problemId} testId="mongo-query-problem" text={text} problem={problem} />
      )}
    </div>
  );
}

export interface MongoFilterBarProps {
  readonly target: MongoCollectionRef;
  readonly state: Pick<DocumentsState, 'draft' | 'problems' | 'showsOptions' | 'info'>;
  readonly isLoading: boolean;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
  /** Before the filter. */
  readonly badges: ReactNode;
  /** The rest of what can be done with the collection. */
  readonly moreItems: readonly MenuItem[];
  readonly onAdd: () => void;
}

export function MongoFilterBar({
  target,
  state,
  isLoading,
  isConnected,
  dispatch,
  badges,
  moreItems,
  onAdd
}: MongoFilterBarProps) {
  const { draft, problems, showsOptions, info } = state;
  const addRefusal = info.kind === 'known' ? info.info.insertRefusal : undefined;
  // The names of the fields are read when someone starts to write a query, not for every collection that opens.
  const [hasBeenUsed, setHasBeenUsed] = useState(false);
  const { analysis } = useCollectionSchema(target, 'small', hasBeenUsed);
  const paths = useMemo(() => (analysis ? queryPaths(analysis.schema) : []), [analysis]);
  const optionsInUse = OPTION_FIELDS.filter(({ field }) => draft[field].trim() !== '').length;
  const isBlank = optionsInUse === 0 && draft.filter === '';
  const run = () => {
    if (isConnected) void runQuery(state, dispatch);
  };
  const explain = () => {
    const query = draftQuery(target.collection, draft);
    if (query) openExplainTab(target, query);
    else dispatch({ type: 'showProblems' });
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
      className="border-border-subtle @container flex flex-col gap-1.5 border-b px-2 py-1"
      onFocus={() => setHasBeenUsed(true)}
    >
      <div className="flex items-start gap-1.5">
        {badges}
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
        {!isBlank && (
          <Button
            variant="icon"
            size="sm"
            title="Clear the filter and the options"
            aria-label="Reset"
            data-testid="mongo-query-reset"
            disabled={!isConnected}
            onClick={() => dispatch({ type: 'reset' })}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        )}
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
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-document-add"
          disabled={addRefusal !== undefined}
          title={addRefusal}
          onClick={onAdd}
        >
          <Plus size={13} aria-hidden="true" />
          {/* In a narrow tab the filter needs the room. */}
          <span className="hidden @2xl:inline">Add Document</span>
        </Button>
        <PopupMenuButton
          label="More"
          testId="mongo-documents-more"
          variant="icon"
          items={() => [
            { label: 'Explain This Query', disabled: !isConnected, onClick: explain },
            { divider: true },
            ...moreItems
          ]}
        >
          <MoreVertical size={14} aria-hidden="true" />
        </PopupMenuButton>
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
