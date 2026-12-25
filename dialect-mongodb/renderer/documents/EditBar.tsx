import { Pencil, X } from 'lucide-react';
import { Button, Checkbox } from '@host/renderer/ui';
import {
  countText,
  stagedSummary,
  type StagedDocument,
  type UnsavedOutcome
} from '@ext/dialect-mongodb/shared/stagedEdits';
import { hostDialogs } from '@host/renderer/dialogs';
import { MarkBadge, stagedName } from './StagedMark';
import type { DocumentEditing } from './useDocumentEditing';

/** Under the documents while something is not saved, or a change was just refused. */
export function EditBar({ editing }: { readonly editing: DocumentEditing }) {
  const { staged, stage, showDialog } = editing;
  const { documents, refusal, isSaving } = staged;
  const discardAll = async () => {
    const isSure = await hostDialogs.confirm({
      title: 'Discard all changes?',
      message: `Changes to ${countText(documents.length, 'document')} were not saved and will be lost.`,
      confirmText: 'Discard',
      isDangerous: true
    });
    if (isSure) stage({ type: 'discardAll' });
  };
  return (
    <>
      {refusal !== undefined && (
        <div
          role="alert"
          data-testid="mongo-edit-refused"
          className="bg-warning-subtle text-text-primary border-border-subtle flex items-center gap-2 border-t px-3 py-1 text-xs"
        >
          <span className="min-w-0 flex-1 break-words">{refusal}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Dismiss"
            onClick={() => stage({ type: 'clearRefusal' })}
          >
            <X size={12} aria-hidden="true" />
          </Button>
        </div>
      )}
      {documents.length > 0 && (
        <div
          data-testid="mongo-edit-bar"
          className="bg-bg-surface border-border shrink-0 border-t text-xs"
        >
          <Outcomes editing={editing} />
          <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
            <Pencil size={13} className="text-warning shrink-0" aria-hidden="true" />
            <span className="text-warning-text min-w-0 flex-1 font-medium" role="status">
              {stagedSummary(documents)}
            </span>
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-edit-discard"
              disabled={isSaving}
              onClick={() => void discardAll()}
            >
              Discard
            </Button>
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-edit-review"
              disabled={isSaving}
              onClick={() => showDialog({ kind: 'review' })}
            >
              Review
            </Button>
            <SaveControls editing={editing} />
          </div>
        </div>
      )}
    </>
  );
}

/** Save, and whether all of it is one transaction: in the bar and in the review. */
export function SaveControls({ editing }: { readonly editing: DocumentEditing }) {
  const { staged, isConnected, wantsTransaction, transactionRefusal, setWantsTransaction, save } =
    editing;
  return (
    <>
      <span
        className="flex shrink-0"
        title={
          transactionRefusal ??
          'Saves in one transaction: when one document cannot be saved, none is.'
        }
      >
        <Checkbox
          label="All or nothing"
          checked={wantsTransaction}
          disabled={staged.isSaving || (transactionRefusal !== undefined && !wantsTransaction)}
          onChange={event => setWantsTransaction(event.target.checked)}
        />
      </span>
      <Button
        variant="success"
        size="sm"
        data-testid="mongo-edit-save"
        loading={staged.isSaving}
        disabled={staged.isSaving || !isConnected || staged.documents.length === 0}
        onClick={() => void save()}
      >
        Save
      </Button>
    </>
  );
}

// ── What a save left open ──

function Outcomes({ editing }: { readonly editing: DocumentEditing }) {
  const open = editing.staged.documents.flatMap(document =>
    document.outcome ? [{ document, outcome: document.outcome }] : []
  );
  if (open.length === 0) return null;
  return (
    <ul className="border-border-subtle m-0 max-h-40 list-none overflow-y-auto border-b p-0">
      {open.map(({ document, outcome }) => (
        <OutcomeRow key={document.id} document={document} outcome={outcome} editing={editing} />
      ))}
    </ul>
  );
}

function OutcomeRow({
  document,
  outcome,
  editing
}: {
  readonly document: StagedDocument;
  readonly outcome: UnsavedOutcome;
  readonly editing: DocumentEditing;
}) {
  const { staged, isConnected, reload, showDialog, stage } = editing;
  const { id } = document;
  const canReload = outcome.kind === 'conflict' || outcome.kind === 'unknown';
  return (
    <li
      data-testid={`mongo-outcome-${outcome.kind}`}
      className="flex items-center gap-2 px-3 py-0.5"
    >
      <MarkBadge staged={document} />
      <code className="text-text-primary max-w-1/3 shrink-0 truncate font-mono">
        {stagedName(document)}
      </code>
      <span
        role="alert"
        className={`min-w-0 flex-1 break-words ${outcome.kind === 'notSaved' ? 'text-text-secondary' : 'text-error'}`}
      >
        {outcomeText(outcome)}
      </span>
      {outcome.kind === 'conflict' && (
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-outcome-compare"
          onClick={() => showDialog({ kind: 'compare', id })}
        >
          Compare
        </Button>
      )}
      {canReload && (
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-outcome-reload"
          disabled={staged.isSaving || !isConnected}
          title={
            outcome.kind === 'conflict'
              ? 'Drops your changes and shows what is there now'
              : 'Looks up whether the change was written'
          }
          onClick={() => void reload(id)}
        >
          Reload
        </Button>
      )}
      {!canReload && (
        <Button
          variant="ghost"
          size="sm"
          data-testid="mongo-outcome-discard"
          disabled={staged.isSaving}
          onClick={() => stage({ type: 'discard', id })}
        >
          Discard
        </Button>
      )}
    </li>
  );
}

function outcomeText(outcome: UnsavedOutcome): string {
  switch (outcome.kind) {
    case 'conflict':
      return 'Someone else changed this document since you loaded it. Nothing was overwritten.';
    case 'gone':
      return 'This document no longer exists.';
    case 'needsConfirmation':
      return `Not deleted: ${outcome.reason}`;
    case 'refused':
      return outcome.reason;
    case 'failed':
      return outcome.message;
    case 'unknown':
      return `No answer came, so this may already be saved. Reload to find out. (${outcome.message})`;
    case 'notSaved':
      return 'Not saved.';
    default:
      return outcome satisfies never;
  }
}
