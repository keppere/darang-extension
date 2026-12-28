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
import { StagePreviewPanel, type PreviewedDocument } from './StagePreviewPanel';
import { useIsSettled } from './useIsSettled';

const MAX_ROWS = 16;

const COMPLETED: Readonly<Record<string, CompletionSource['completed']>> = {
  $match: 'filter',
  $project: 'fields',
  $sort: 'fields'
};

export interface StageRowProps {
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
  readonly onOpenDocument: (document: PreviewedDocument) => void;
}

export function StageRow({
  target,
  stages,
  at,
  isLocked,
  paths,
  showsPreview,
  isVisible,
  hasSearch,
  dispatch,
  onTogglePreview,
  onOpenDocument
}: StageRowProps) {
  const stage = stages[at];
  const { id, operator, body, enabled, comment } = stage;
  const mistake = useMemo(() => stageProblem(stage), [stage]);
  const problem = useIsSettled(body) ? mistake : undefined;
  const misplaced = placeProblem(stages, at);
  const problemId = useId();
  const completed = COMPLETED[operator];
  const label = operator || 'Unknown stage';

  return (
    <li
      data-testid="mongo-stage"
      data-operator={operator}
      className="border-border-subtle @container list-none border-b"
    >
      <div className="flex flex-wrap items-start gap-1.5 py-1 pr-1.5 pl-2">
        <span className="text-text-muted w-6 pt-1 text-right text-xs tabular-nums">{at + 1}</span>
        <span className="pt-1">
          <Toggle
            bare
            aria-label={`Use stage ${at + 1}`}
            data-testid="mongo-stage-enabled"
            checked={enabled}
            disabled={isLocked}
            onChange={event => dispatch({ type: 'setEnabled', id, enabled: event.target.checked })}
          />
        </span>
        <div className="w-36">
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
        <div
          className={`order-last min-w-0 basis-full @2xl:order-none @2xl:flex-1 @2xl:basis-0 ${enabled ? '' : 'opacity-60'}`}
        >
          {comment && (
            <p className="text-text-muted m-0 pb-1 text-xs whitespace-pre-wrap italic">{comment}</p>
          )}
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
            <TextProblem
              id={problemId}
              testId="mongo-stage-problem"
              text={body}
              problem={problem}
            />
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
        <div className="ml-auto flex shrink-0 items-center">
          <StageButtons
            id={id}
            label={label}
            at={at}
            count={stages.length}
            isLocked={isLocked}
            onAction={dispatch}
          />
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
      </div>
      {showsPreview && (
        <StagePreviewPanel
          target={target}
          stages={stages}
          stageId={id}
          isVisible={isVisible}
          onOpenDocument={onOpenDocument}
        />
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
    <>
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
    </>
  );
}
