import { useState } from 'react';
import { Button, Dialog, SegmentedControl } from '@host/renderer/ui';
import type { MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import {
  countText,
  stagedChanges,
  type StagedChange,
  type StagedDocument
} from '@ext/dialect-mongodb/shared/stagedEdits';
import { stagedCommandText } from '@ext/dialect-mongodb/shared/stagedSave';
import { previewText, typeLabel } from '@ext/dialect-mongodb/shared/valueText';
import { SaveControls } from './EditBar';
import { pathText } from './FieldDialog';
import { MarkBadge, stagedName } from './StagedMark';
import type { DocumentEditing } from './useDocumentEditing';

const MAX_SHOWN = 100;
const MAX_VALUE_TEXT = 300;

type ReviewView = 'changes' | 'commands';

const VIEWS: { value: ReviewView; label: string }[] = [
  { value: 'changes', label: 'Changes' },
  { value: 'commands', label: 'Commands' }
];

/** Everything that is not saved yet, and the commands a save runs. */
export function ReviewDialog({ editing }: { readonly editing: DocumentEditing }) {
  const [view, setView] = useState<ReviewView>('changes');
  const { staged, scope, showDialog } = editing;
  const { documents } = staged;
  const shown = documents.slice(0, MAX_SHOWN);
  const { target } = scope;
  return (
    <Dialog
      isOpen
      onClose={() => showDialog(undefined)}
      title={`Review ${countText(documents.length, 'document')}`}
      size="xl"
      headerRight={
        <SegmentedControl
          size="sm"
          ariaLabel="Show"
          value={view}
          options={VIEWS}
          onChange={setView}
        />
      }
    >
      <div data-testid="mongo-review" className="contents">
        <Dialog.Body className="min-h-60">
          {documents.length === 0 && (
            <p className="text-text-secondary m-0 text-sm">There is nothing left to save.</p>
          )}
          {view === 'changes' &&
            shown.map(document => (
              <DocumentChanges key={document.id} document={document} editing={editing} />
            ))}
          {view === 'commands' && target && <Commands documents={shown} target={target} />}
          {documents.length > MAX_SHOWN && (
            <p className="text-text-secondary m-0 text-xs">
              And {countText(documents.length - MAX_SHOWN, 'more document')}, which will be saved
              too.
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <SaveControls editing={editing} />
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

function Commands({
  documents,
  target
}: {
  readonly documents: readonly StagedDocument[];
  readonly target: MongoEditTarget;
}) {
  return (
    <pre
      data-testid="mongo-review-commands"
      className="text-text-primary bg-bg-surface border-border-subtle m-0 rounded border p-2 font-mono text-xs break-words whitespace-pre-wrap select-text"
    >
      {documents.map(document => stagedCommandText(target, document)).join('\n\n')}
    </pre>
  );
}

function DocumentChanges({
  document,
  editing
}: {
  readonly document: StagedDocument;
  readonly editing: DocumentEditing;
}) {
  const { id } = document;
  const { stage, staged } = editing;
  return (
    <section
      data-testid="mongo-review-document"
      className="border-border-subtle rounded border text-xs"
    >
      <div className="bg-bg-surface flex items-center gap-2 px-2 py-1">
        <MarkBadge staged={document} />
        <code className="text-text-primary min-w-0 flex-1 truncate font-mono">
          {stagedName(document)}
        </code>
        <Button
          variant="ghost"
          size="sm"
          disabled={staged.isSaving}
          onClick={() => stage({ type: 'discard', id })}
        >
          Discard
        </Button>
      </div>
      {stagedChanges(document).map(change => (
        <div
          key={change.seq}
          data-testid="mongo-review-change"
          className="border-border-subtle flex items-start gap-2 border-t px-2 py-1"
        >
          <div className="min-w-0 flex-1 leading-5">
            <ChangeText change={change} />
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={staged.isSaving}
            onClick={() => stage({ type: 'undo', id, seq: change.seq })}
          >
            {change.dependents === 0
              ? 'Undo'
              : `Undo this and ${countText(change.dependents, 'later change')}`}
          </Button>
        </div>
      ))}
    </section>
  );
}

function ChangeText({ change }: { readonly change: StagedChange }) {
  const { kind, path, newName, before, after } = change;
  const name = <code className="text-text-primary font-mono break-all">{pathText(path)}</code>;
  switch (kind) {
    case 'insert':
      return <>Added as a new document</>;
    case 'delete':
      return <>Deleted</>;
    case 'replace':
      return <>Edited as text</>;
    case 'unset':
      return (
        <>
          {name} removed <ValueText value={before} />
        </>
      );
    case 'rename':
      return (
        <>
          {name} renamed to <code className="text-text-primary font-mono">{newName}</code>
        </>
      );
    case 'set':
      return (
        <>
          {name} {before ? <ValueText value={before} /> : 'added'} → <ValueText value={after} />
        </>
      );
    default:
      return kind satisfies never;
  }
}

function ValueText({ value }: { readonly value?: MongoValue }) {
  if (!value) return null;
  return (
    <span className="text-text-secondary">
      <code className="font-mono break-all">{previewText(value, MAX_VALUE_TEXT)}</code>{' '}
      <span className="text-text-muted">{typeLabel(value)}</span>
    </span>
  );
}
