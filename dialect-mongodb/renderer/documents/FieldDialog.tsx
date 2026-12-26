import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { Button, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { valueAt, type MongoPath } from '@ext/dialect-mongodb/shared/editPlan';
import { sameMongoValue } from '@ext/dialect-mongodb/shared/mongoEjson';
import { mongoString, type MongoValueKind } from '@ext/dialect-mongodb/shared/mongoValue';
import { stepRefusal, type DocumentStep } from '@ext/dialect-mongodb/shared/stagedEdits';
import {
  draftAs,
  draftOf,
  isValueless,
  offeredKinds,
  readDraft,
  type ValueDraft,
  type ValueDraftResult
} from '@ext/dialect-mongodb/shared/valueDraft';
import { TextProblem } from './TextProblem';
import type { DocumentEditing, FieldDialogState } from './useDocumentEditing';

const TITLES: Readonly<Record<FieldDialogState['kind'], string>> = {
  editField: 'Edit value',
  renameField: 'Rename field',
  addField: 'Add field'
};

const BOOLS = [
  { value: 'true', label: 'true' },
  { value: 'false', label: 'false' }
];

/** Reads as the shell would: `lines.0.sku`. */
export function pathText(path: MongoPath): string {
  return path.join('.');
}

/** A value, its type or its name, for one field or array item. */
export function FieldDialog({
  editing,
  dialog
}: {
  readonly editing: DocumentEditing;
  readonly dialog: FieldDialogState;
}) {
  const { scope, staged, stage, showDialog } = editing;
  const { subject, document, kind } = dialog;
  const [name, setName] = useState(() => startingName(dialog));
  const [draft, setDraft] = useState(() => startingDraft(dialog));
  const [refusal, setRefusal] = useState<string>();
  const parent = dialog.kind === 'addField' ? valueAt(document, dialog.parentPath) : undefined;
  const isItem = parent?.kind === 'array';
  const needsName = kind === 'renameField' || (kind === 'addField' && !isItem);
  const needsValue = kind !== 'renameField';
  const read = readDraft(draft);

  const step = ((): DocumentStep | undefined => {
    if (needsName && name === '') return undefined;
    if (dialog.kind === 'renameField') return { kind: 'rename', path: dialog.path, name };
    if (!read.ok) return undefined;
    const path =
      dialog.kind === 'addField'
        ? [...dialog.parentPath, parent?.kind === 'array' ? parent.items.length : name]
        : dialog.path;
    return { kind: 'set', path, value: read.value };
  })();
  const isTaken =
    kind === 'addField' && step?.kind === 'set' && valueAt(document, step.path) !== undefined;
  const problem = isTaken
    ? 'There is already a field with this name.'
    : step && scope.target && !isUnchanged(dialog, step)
      ? stepRefusal(scope.target, staged, subject, step)
      : undefined;
  const canApply = step !== undefined && problem === undefined;

  const apply = () => {
    if (!canApply || !scope.target) return;
    const refused = isUnchanged(dialog, step)
      ? undefined
      : stage({ type: 'change', target: scope.target, subject, step });
    setRefusal(refused);
    if (!refused) showDialog(undefined);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    // In shell text Enter starts a new line, as an object or array takes several.
    const isInShellText = event.target instanceof HTMLTextAreaElement && draft.syntax === 'shell';
    if (event.shiftKey || (isInShellText && !event.ctrlKey && !event.metaKey)) return;
    if (event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    apply();
  };

  const title = isItem ? 'Add item' : TITLES[kind];
  const place = pathText(kind === 'addField' ? dialog.parentPath : dialog.path);
  return (
    <Dialog isOpen onClose={() => showDialog(undefined)} title={title} size="lg">
      <div data-testid="mongo-field-dialog" onKeyDown={handleKeyDown}>
        <Dialog.Body>
          {place && (
            <code className="text-text-secondary truncate font-mono text-xs" title={place}>
              {place}
            </code>
          )}
          {needsName && (
            <Input
              label="Name"
              size="sm"
              data-testid="mongo-field-name"
              className="font-mono!"
              value={name}
              autoFocus={dialog.kind !== 'addField' || dialog.name === undefined}
              spellCheck={false}
              onChange={event => setName(event.target.value)}
            />
          )}
          {needsValue && (
            <ValueFields
              draft={draft}
              read={read}
              isFocused={!needsName || (dialog.kind === 'addField' && dialog.name !== undefined)}
              onChange={setDraft}
            />
          )}
          {(problem ?? refusal) && (
            <p role="alert" data-testid="mongo-field-refusal" className="text-error m-0 text-xs">
              {problem ?? refusal}
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={() => showDialog(undefined)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-field-apply"
            disabled={!canApply}
            onClick={apply}
          >
            Apply
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

function startingName(dialog: FieldDialogState): string {
  if (dialog.kind === 'renameField') return String(dialog.path.at(-1));
  return (dialog.kind === 'addField' && dialog.name) || '';
}

function startingDraft(dialog: FieldDialogState): ValueDraft {
  const value = dialog.kind === 'editField' ? valueAt(dialog.document, dialog.path) : undefined;
  return draftOf(value ?? mongoString(''));
}

function isUnchanged({ document }: FieldDialogState, step: DocumentStep): boolean {
  if (step.kind === 'set') return sameMongoValue(valueAt(document, step.path), step.value);
  return step.kind === 'rename' && step.path.at(-1) === step.name;
}

function ValueFields({
  draft,
  read,
  isFocused,
  onChange
}: {
  readonly draft: ValueDraft;
  readonly read: ValueDraftResult;
  readonly isFocused: boolean;
  readonly onChange: (draft: ValueDraft) => void;
}) {
  const problemId = useId();
  const { kind, syntax, text } = draft;
  const lines = text.split('\n').length;
  const wasSelected = useRef(false);
  // Typing replaces the old value, as in a grid; a later click keeps the caret where it was put.
  const selectOnce = (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isFocused && !wasSelected.current) event.target.select();
    wasSelected.current = true;
  };
  const setText = (next: string) => onChange({ ...draft, text: next });
  return (
    <>
      <Select
        label="Type"
        size="sm"
        data-testid="mongo-field-type"
        value={kind}
        options={offeredKinds(kind).map(option => ({ ...option }))}
        onChange={event =>
          onChange(draftAs(draft, event.target.value as MongoValueKind, Date.now()))
        }
      />
      {kind === 'bool' && (
        <SegmentedControl
          size="sm"
          ariaLabel="Value"
          value={text}
          options={BOOLS}
          onChange={setText}
        />
      )}
      {kind !== 'bool' && !isValueless(kind) && (
        <Input
          multiline
          rows={Math.min(14, Math.max(syntax === 'shell' && lines > 1 ? 6 : 2, lines))}
          label="Value"
          size="sm"
          data-testid="mongo-field-value"
          className={`resize-y font-mono! ${read.ok ? '' : 'border-error!'}`}
          value={text}
          autoFocus={isFocused}
          onFocus={selectOnce}
          spellCheck={false}
          aria-invalid={!read.ok}
          aria-describedby={read.ok ? undefined : problemId}
          hint={
            syntax === 'shell'
              ? 'In shell syntax. Ctrl+Enter applies.'
              : 'Enter applies, Shift+Enter breaks the line.'
          }
          onChange={event => setText(event.target.value)}
        />
      )}
      {!read.ok &&
        (read.problem ? (
          <TextProblem
            id={problemId}
            testId="mongo-field-problem"
            text={text}
            problem={read.problem}
          />
        ) : (
          <p
            id={problemId}
            role="alert"
            data-testid="mongo-field-problem"
            className="text-error m-0 text-xs"
          >
            {read.message}
          </p>
        ))}
    </>
  );
}
