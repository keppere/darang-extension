import { Button, Dialog } from '@host/renderer/ui';
import { closeExport, saveExport, type ExportSession } from './export.store';

interface ExportDialogProps {
  session: ExportSession;
}

/** Shown before a collection leaves Darang: what the file lacks, and which credentials it would hold. */
export function ExportDialog({ session }: ExportDialogProps) {
  const { name, check, isSaving = false, error } = session;
  const more = check ? check.literalSecretCount - check.literalSecrets.length : 0;
  return (
    <Dialog isOpen onClose={closeExport} title={`Export “${name}”`} size="lg">
      <Dialog.Body>
        {error && (
          <div role="alert" className="text-error bg-error-muted rounded-md p-2 text-sm">
            {error}
          </div>
        )}
        <p className="text-text-secondary m-0 text-sm">
          The collection is saved as JSON v2.1. Secrets of your environments are not in it: the
          places that use them say {'{{name}}'}.
        </p>
        {!check && !error && (
          <p className="text-text-muted m-0 text-sm">Checking the collection…</p>
        )}
        {check && check.literalSecretCount > 0 && (
          <div
            role="note"
            className="border-warning-border bg-warning-muted rounded-md border p-2 text-sm"
          >
            <p className="text-text-primary m-0 font-semibold">
              Passwords or tokens are written out in this collection, and would be in the file:
            </p>
            <ul className="m-0 mt-1 max-h-40 list-disc overflow-y-auto pl-5">
              {check.literalSecrets.map((place, index) => (
                // As below: two requests can have the same name.
                <li key={index}>{place}</li>
              ))}
              {more > 0 && <li>and {more} more</li>}
            </ul>
            <p className="text-text-secondary m-0 mt-1">
              To keep them out, cancel, put them in an environment as secrets, and use {'{{name}}'}{' '}
              instead.
            </p>
          </div>
        )}
        {check && check.notes.length > 0 && (
          <ul
            className="text-text-secondary m-0 max-h-48 list-disc overflow-y-auto pl-5 text-sm"
            data-testid="http-export-notes"
          >
            {check.notes.map((note, index) => (
              // Notes never change while they are shown, and two can be the same.
              <li key={index}>{note}</li>
            ))}
          </ul>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button disabled={isSaving} onClick={closeExport}>
          Cancel
        </Button>
        <Button
          variant={check?.literalSecretCount ? 'warning' : 'primary'}
          loading={isSaving}
          disabled={!check || isSaving}
          onClick={() => void saveExport()}
        >
          {check?.literalSecretCount ? 'Export with them…' : 'Export…'}
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
