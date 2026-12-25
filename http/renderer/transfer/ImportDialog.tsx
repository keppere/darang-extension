import { useState, type DragEvent } from 'react';
import { FileUp } from 'lucide-react';
import { Button, Dialog, Input } from '@host/renderer/ui';
import { useEnvironmentsStore } from '../environments.store';
import {
  closeImport,
  readDroppedFile,
  readPastedText,
  readPickedFile,
  saveImport,
  type ImportSession
} from './import.store';
import { ImportPreviewForm } from './ImportPreviewForm';
import { formProblem } from './importPlan';
import { droppedFile, hasFiles } from './fileDrop';

/** From here on, a paste is read at once: a text field this full would hold up the window. */
const MAX_SHOWN_PASTE = 100_000;

function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" className="text-error bg-error-muted rounded-md p-2 text-sm">
      {message}
    </div>
  );
}

/** Asks for a file, or a text to read. */
function SourceStep({ isReading }: { isReading: boolean }) {
  const [text, setText] = useState('');
  return (
    <>
      <p className="text-text-secondary m-0 text-sm">
        Import a collection (JSON v2.1), an OpenAPI 3 description (JSON or YAML), an environment
        (JSON) or a cURL command. Nothing in it is run, and nothing is saved until you have seen
        what it holds.
      </p>
      <div>
        <Button
          icon={<FileUp size={14} />}
          loading={isReading}
          disabled={isReading}
          onClick={() => void readPickedFile()}
        >
          Choose a file…
        </Button>
        <span className="text-text-muted ml-3 text-xs">or drop it here</span>
      </div>
      <Input
        multiline
        rows={7}
        label="Or paste it"
        className="font-mono text-xs"
        spellCheck={false}
        disabled={isReading}
        placeholder="curl https://api.example.com/users"
        value={text}
        onChange={event => setText(event.target.value)}
        onPaste={event => {
          const pasted = event.clipboardData.getData('text');
          if (pasted.length < MAX_SHOWN_PASTE) return;
          event.preventDefault();
          const { selectionStart, selectionEnd } = event.currentTarget;
          const before = text.slice(0, selectionStart ?? text.length);
          void readPastedText(before + pasted + text.slice(selectionEnd ?? text.length));
        }}
      />
      <div className="flex justify-end gap-2">
        <Button onClick={closeImport}>Cancel</Button>
        <Button
          variant="primary"
          disabled={isReading || text.trim() === ''}
          onClick={() => void readPastedText(text)}
        >
          Continue
        </Button>
      </div>
    </>
  );
}

interface ImportDialogProps {
  session: ImportSession;
}

export function ImportDialog({ session }: ImportDialogProps) {
  const { read, busy, error, context, stored } = session;
  const environments = useEnvironmentsStore(s => s.environments);
  const problem =
    read && formProblem(read.preview, read.form, context, stored ? undefined : environments);
  const isSaving = busy === 'saving';
  const canDrop = !read && !busy;
  const handleDrop = (event: DragEvent) => {
    const file = droppedFile(event);
    if (!file) return;
    event.preventDefault();
    event.stopPropagation();
    if (canDrop) void readDroppedFile(file);
  };
  return (
    <Dialog
      isOpen
      onClose={closeImport}
      title={read ? `Import “${read.preview.name}”` : 'Import'}
      size="lg"
      closeOnOverlayClick={false}
    >
      <div
        className="contents"
        data-testid="http-import"
        onDragOver={event => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onDrop={handleDrop}
      >
        <Dialog.Body>
          {error && <ErrorNote message={error} />}
          {read ? (
            <ImportPreviewForm
              {...read}
              context={context}
              problem={problem}
              stored={stored}
              isLocked={isSaving}
            />
          ) : (
            <SourceStep isReading={busy === 'reading'} />
          )}
        </Dialog.Body>
        {read && (
          <Dialog.Footer>
            <Button disabled={isSaving} onClick={closeImport}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={isSaving}
              disabled={isSaving || problem !== undefined}
              onClick={() => void saveImport()}
            >
              Import
            </Button>
          </Dialog.Footer>
        )}
      </div>
    </Dialog>
  );
}
