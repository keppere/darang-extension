import { Button, Dialog } from '@host/renderer/ui';
import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { stagedDocument } from '@ext/dialect-mongodb/shared/stagedEdits';
import { comparedFields } from '@ext/dialect-mongodb/shared/stagedSave';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';
import { stagedName } from './StagedMark';
import type { DocumentEditing } from './useDocumentEditing';

const MAX_VALUE_TEXT = 2_000;
const HEAD_CLASS = 'text-text-secondary border-border-subtle border-b px-2 py-1 text-left';

/** A conflict's three versions side by side. It only shows: saving over someone else's change is not offered. */
export function CompareDialog({
  editing,
  id
}: {
  readonly editing: DocumentEditing;
  readonly id: string;
}) {
  const { staged, showDialog, reload, isConnected } = editing;
  const document = stagedDocument(staged, id);
  const outcome = document?.outcome;
  if (!document || outcome?.kind !== 'conflict') return null;
  const isDeleted = document.deletedAt !== undefined;
  const fields = comparedFields(document, outcome.current);
  return (
    <Dialog
      isOpen
      onClose={() => showDialog(undefined)}
      title={`Compare document ${stagedName(document)}`}
      size="xl"
    >
      <div data-testid="mongo-compare" className="contents">
        <Dialog.Body>
          <p className="text-text-secondary m-0 text-xs">
            {isDeleted ? 'You marked this document for deletion. ' : ''}
            Only the fields that differ are shown. To keep your version of one, reload and change it
            again.
          </p>
          <table className="w-full table-fixed border-collapse text-xs">
            <thead>
              <tr>
                <th className={`${HEAD_CLASS} w-1/5`}>Field</th>
                <th className={HEAD_CLASS}>What you loaded</th>
                <th className={HEAD_CLASS}>What you changed</th>
                <th className={HEAD_CLASS}>What is there now</th>
              </tr>
            </thead>
            <tbody>
              {fields.map(({ name, loaded, mine, now, isChangedByMe, isChangedThere }) => (
                <tr key={name} data-testid="mongo-compare-field">
                  <td className="border-border-subtle border-b px-2 py-1 align-top font-mono break-words">
                    {name}
                  </td>
                  <VersionCell value={loaded} />
                  <VersionCell value={mine} isChanged={isChangedByMe} />
                  <VersionCell value={now} isChanged={isChangedThere} />
                </tr>
              ))}
            </tbody>
          </table>
          {fields.length === 0 && (
            <p className="text-text-secondary m-0 text-xs">
              The same fields and values are there, in another order or number.
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={() => showDialog(undefined)}>
            Close
          </Button>
          <Button
            variant="danger"
            size="sm"
            data-testid="mongo-compare-reload"
            disabled={!isConnected}
            onClick={() => void reload(id)}
          >
            Reload and Drop My Changes
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

function VersionCell({
  value,
  isChanged = false
}: {
  readonly value?: MongoValue;
  readonly isChanged?: boolean;
}) {
  return (
    <td
      className={`border-border-subtle border-b px-2 py-1 align-top ${isChanged ? 'bg-warning-subtle' : ''}`}
    >
      {value ? (
        <pre className="text-text-primary m-0 max-h-60 overflow-auto font-mono break-words whitespace-pre-wrap select-text">
          {clipText(prettyShellText(value), MAX_VALUE_TEXT)}
        </pre>
      ) : (
        <span className="text-text-muted italic">not there</span>
      )}
    </td>
  );
}
