import { useDeferredValue, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, Dialog, Input } from '@host/renderer/ui';
import { sameMongoValue } from '@ext/dialect-mongodb/shared/mongoEjson';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { prettyShellText, shellKey, shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import { mongoObject, objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { newObjectId } from '@ext/dialect-mongodb/shared/newObjectId';
import { TextProblem } from './TextProblem';
import type { DocumentDialogState, DocumentEditing } from './useDocumentEditing';

const EMPTY = mongoObject();

/** A whole document as shell text: one that is there, a new one, or a copy with another `_id`. */
export function DocumentDialog({
  editing,
  dialog
}: {
  readonly editing: DocumentEditing;
  readonly dialog: DocumentDialogState;
}) {
  const { scope, stage, showDialog } = editing;
  const problemId = useId();
  const [start] = useState(() => startingText(dialog));
  const [text, setText] = useState(start);
  const [refusal, setRefusal] = useState<string>();
  // Reading a document of several megabytes must not hold up typing.
  const shownText = useDeferredValue(text);
  const shownRead = useMemo(() => readObjectText(shownText), [shownText]);

  const apply = () => {
    const read = readObjectText(text);
    if (!read.ok || !scope.target) return;
    const document = read.object ?? EMPTY;
    const refused = stageDocument(document);
    setRefusal(refused);
    if (!refused) showDialog(undefined);
  };
  const stageDocument = (document: MongoObject): string | undefined => {
    if (dialog.kind === 'addDocument') return stage({ type: 'add', document: withId(document) });
    if (!scope.target || sameMongoValue(document, dialog.document)) return undefined;
    const { subject } = dialog;
    return stage({
      type: 'change',
      target: scope.target,
      subject,
      step: { kind: 'replace', document }
    });
  };
  const close = async () => {
    if (text !== start) {
      const isSure = await hostDialogs.confirm({
        title: 'Discard Your Text?',
        message: 'What you typed in this document has not been applied.',
        confirmText: 'Discard',
        cancelText: 'Keep Editing',
        isDangerous: true
      });
      if (!isSure) return;
    }
    showDialog(undefined);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    apply();
  };

  return (
    <Dialog
      isOpen
      onClose={() => void close()}
      title={dialogTitle(dialog)}
      size="xl"
      // A click beside it must not throw away a text that took a while to write.
      closeOnOverlayClick={false}
    >
      <div data-testid="mongo-document-dialog" onKeyDown={handleKeyDown}>
        <Dialog.Body>
          <Input
            multiline
            rows={18}
            size="sm"
            aria-label="Document"
            data-testid="mongo-document-text"
            className={`resize-y font-mono! ${shownRead.ok ? '' : 'border-error!'}`}
            value={text}
            autoFocus
            spellCheck={false}
            aria-invalid={!shownRead.ok}
            aria-describedby={shownRead.ok ? undefined : problemId}
            hint="In shell syntax. Ctrl+Enter applies."
            onChange={event => {
              setText(event.target.value);
              setRefusal(undefined);
            }}
          />
          {!shownRead.ok && (
            <TextProblem
              id={problemId}
              testId="mongo-document-problem"
              text={shownText}
              problem={shownRead.problem}
            />
          )}
          {refusal && (
            <p role="alert" data-testid="mongo-document-refusal" className="text-error m-0 text-xs">
              {refusal}
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={() => void close()}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-document-apply"
            disabled={!shownRead.ok}
            onClick={apply}
          >
            Apply
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

/** A new document starts with an empty line to write its fields on. */
function startingText(dialog: DocumentDialogState): string {
  if (dialog.kind === 'editDocument' || dialog.isCopy) return prettyShellText(dialog.document);
  const fields = dialog.document.entries.map(
    ([key, value]) => `  ${shellKey(key)}: ${shellText(value)},\n`
  );
  return `{\n${fields.join('')}  \n}`;
}

function dialogTitle(dialog: DocumentDialogState): string {
  if (dialog.kind === 'editDocument') return 'Edit document';
  return dialog.isCopy ? 'Duplicate document' : 'Add document';
}

/** The server would choose an `_id` of its own, and a save without an answer could then add the document twice. */
function withId(document: MongoObject): MongoObject {
  return objectEntry(document, '_id')
    ? document
    : mongoObject([['_id', newObjectId()], ...document.entries]);
}
