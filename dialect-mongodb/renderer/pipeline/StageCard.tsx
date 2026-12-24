import { useId, useMemo, type Dispatch, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, Trash2 } from 'lucide-react';
import { Button, Select, Toggle } from '@host/renderer/ui';
import type { PipelineAction } from '@ext/dialect-mongodb/shared/pipelineBuilder';
import {
  offeredStages,
  placeProblem,
  stageProblem,
  type PipelineStage
} from '@ext/dialect-mongodb/shared/pipelineStages';
import type { QueryPath } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoCollectionRef } from '../collectionTabs';
import { QueryInput } from '../completion/QueryInput';
import type { CompletionSource } from '../completion/useQueryCompletion';
import { TextProblem } from '../documents/TextProblem';
import { StagePreviewPanel } from './StagePreviewPanel';

const MAX_ROWS = 16;

const COMPLETED: Readonly<Record<string, CompletionSource['completed']>> = {
  $match: 'filter',
  $project: 'fields',
  $sort: 'fields'
};

export interface StageCardProps {
  readonly target: MongoCollectionRef;
  readonly stages: readonly PipelineStage[];
  readonly at: number;
  readonly isLocked: boolean;
  /** Absent where a stage before it changes the documents, so that the collection's fields say nothing. */
  readonly paths: readonly QueryPath[] | undefined;
  readonly showsPreview: boolean;
  readonly isVisible: boolean;
  /** The server has the stages of Search. */
  readonly hasSearch: boolean;
  readonly dispatch: Dispatch<PipelineAction>;
  readonly onTogglePreview: (id: string) => void;
}

export function StageCard({
  target,
  stages,
  at,
  isLocked,
  paths,
  showsPreview,
  isVisible,
  hasSearch,
  dispatch,
  onTogglePreview
}: StageCardProps) {
  const stage = stages[at];
  const { id, operator, body, enabled, comment } = stage;
  const problem = useMemo(() => stageProblem(stage), [stage]);
  const misplaced = placeProblem(stages, at);
  const problemId = useId();
  const completed = COMPLETED[operator];
  const label = operator || 'Unknown stage';

  return (
    <li
      data-testid="mongo-stage"
      data-operator={operator}
      className="border-border bg-bg-surface list-none rounded-md border"
    >
      <div className="flex items-center gap-2 px-2 py-1.5">
        <Toggle
          bare
          aria-label={`Use stage ${at + 1}`}
          data-testid="mongo-stage-enabled"
          checked={enabled}
          disabled={isLocked}
          onChange={event => dispatch({ type: 'setEnabled', id, enabled: event.target.checked })}
        />
        <span className="text-text-muted text-xs">{at + 1}</span>
        <div className="w-44">
          <Select
            size="sm"
            aria-label={`Operator of stage ${at + 1}`}
            data-testid="mongo-stage-operator"
            className="font-mono!"
            options={operatorOptions(operator, offeredStages(stages.slice(0, at), hasSearch))}
            value={operator}
            disabled={isLocked}
            onChange={event => dispatch({ type: 'setOperator', id, operator: event.target.value })}
          />
        </div>
        <StageButtons
          id={id}
          label={label}
          at={at}
          count={stages.length}
          isLocked={isLocked}
          onAction={dispatch}
        />
      </div>
      {comment && (
        <p className="text-text-muted m-0 px-3 pb-1 text-xs whitespace-pre-wrap italic">
          {comment}
        </p>
      )}
      <div className={`px-2 pb-2 ${enabled ? '' : 'opacity-60'}`}>
        <QueryInput
          text={body}
          maxRows={MAX_ROWS}
          label={`Body of ${label}, stage ${at + 1}`}
          testId="mongo-stage-body"
          problemId={problem && problemId}
          readOnly={isLocked}
          completion={completed && paths && !isLocked ? { completed, paths } : undefined}
          onChange={text => dispatch({ type: 'setBody', id, body: text })}
        />
        {problem && (
          <TextProblem id={problemId} testId="mongo-stage-problem" text={body} problem={problem} />
        )}
        {misplaced && (
          <p
            role="alert"
            data-testid="mongo-stage-misplaced"
            className="text-error m-0 mt-1 text-xs"
          >
            {misplaced}
          </p>
        )}
      </div>
      <div className="border-border-subtle border-t px-1 py-0.5">
        <Button
          variant="ghost"
          size="sm"
          data-testid="mongo-stage-preview-toggle"
          aria-expanded={showsPreview}
          onClick={() => onTogglePreview(id)}
        >
          {showsPreview ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          Preview
        </Button>
      </div>
      {showsPreview && (
        <StagePreviewPanel target={target} stages={stages} stageId={id} isVisible={isVisible} />
      )}
    </li>
  );
}

function operatorOptions(operator: string, offered: readonly string[]) {
  const names = offered.includes(operator) ? offered : [operator, ...offered];
  return names.map(value => ({ value, label: value || 'Choose…' }));
}

interface StageButton {
  readonly testId: string;
  readonly name: string;
  readonly icon: ReactNode;
  readonly isOff?: boolean;
  readonly action: PipelineAction;
}

function StageButtons({
  id,
  label,
  at,
  count,
  isLocked,
  onAction
}: {
  readonly id: string;
  readonly label: string;
  readonly at: number;
  readonly count: number;
  readonly isLocked: boolean;
  readonly onAction: (action: PipelineAction) => void;
}) {
  const buttons: StageButton[] = [
    {
      testId: 'mongo-stage-up',
      name: 'Move up',
      icon: <ArrowUp size={13} />,
      isOff: at === 0,
      action: { type: 'move', id, by: -1 }
    },
    {
      testId: 'mongo-stage-down',
      name: 'Move down',
      icon: <ArrowDown size={13} />,
      isOff: at === count - 1,
      action: { type: 'move', id, by: 1 }
    },
    {
      testId: 'mongo-stage-duplicate',
      name: 'Duplicate',
      icon: <Copy size={13} />,
      action: { type: 'duplicate', id }
    },
    {
      testId: 'mongo-stage-remove',
      name: 'Delete',
      icon: <Trash2 size={13} />,
      action: { type: 'remove', id }
    }
  ];
  return (
    <div className="ml-auto flex items-center gap-0.5">
      {buttons.map(({ testId, name, icon, isOff, action }) => (
        <Button
          key={testId}
          variant="icon"
          size="sm"
          title={name}
          aria-label={`${name}: ${label}, stage ${at + 1}`}
          data-testid={testId}
          disabled={isLocked || isOff}
          onClick={() => onAction(action)}
        >
          {icon}
        </Button>
      ))}
    </div>
  );
}
