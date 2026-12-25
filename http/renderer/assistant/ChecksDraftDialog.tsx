import type { HttpCapture, HttpCheck } from '@ext/http/shared/collection.types';
import { captureText, checkDemand, checkSubject } from '@ext/http/shared/checks/checkTexts';
import { getHostConnection } from '@host/renderer/query';
import { Button, Dialog } from '@host/renderer/ui';
import { shownScript } from '../request/scripts/shownScript';
import type { ChecksDraft } from './drafts.store';

const UNKNOWN = 'An entry this version of Darang does not know';

const checkText = (check: HttpCheck): string =>
  check.kind === 'unsupported'
    ? UNKNOWN
    : `${checkSubject(check)} ${checkDemand(check, check.expected)}`;

const offText = (entry: HttpCheck | HttpCapture): string =>
  entry.kind !== 'unsupported' && entry.enabled === false ? ' (off)' : '';

/** One entry in words. What cannot be seen is named, as in a script. */
function CheckLine({ check }: { check: HttpCheck }) {
  return (
    <li className="text-text-primary text-sm break-words whitespace-pre-wrap">
      {shownScript(checkText(check))}
      {offText(check)}
      {check.kind === 'database' && (
        <div className="mt-1 flex flex-col gap-1">
          <span className="text-text-secondary text-xs">
            Asks{' '}
            {shownScript(
              getHostConnection(check.connectionId)?.name ?? 'a connection that is not here'
            )}
            {check.database ? `, database ${shownScript(check.database)}` : ''}, with this query:
          </span>
          {/* Whole and wrapped, so that nothing is out of sight in a box of its own. */}
          <pre className="border-border-subtle bg-bg-surface m-0 rounded-md border p-2 font-mono text-xs break-all whitespace-pre-wrap">
            {shownScript(check.query.text)}
          </pre>
        </div>
      )}
    </li>
  );
}

function CaptureLine({ capture }: { capture: HttpCapture }) {
  return (
    <li className="text-text-primary text-sm break-words whitespace-pre-wrap">
      {capture.kind === 'unsupported' ? UNKNOWN : shownScript(captureText(capture))}
      {offText(capture)}
    </li>
  );
}

interface EntriesProps {
  title: string;
  testId: string;
  checks: readonly HttpCheck[];
  captures: readonly HttpCapture[];
}

function Entries({ title, testId, checks, captures }: EntriesProps) {
  return (
    <section aria-label={title} data-testid={testId}>
      <h3 className="text-text-primary m-0 text-sm font-semibold">{title}</h3>
      {checks.length + captures.length === 0 ? (
        <p className="text-text-muted m-0 text-sm">Nothing yet</p>
      ) : (
        <ul className="my-1 list-disc space-y-1 pl-5">
          {checks.map(check => (
            <CheckLine key={check.id} check={check} />
          ))}
          {captures.map(capture => (
            <CaptureLine key={capture.id} capture={capture} />
          ))}
        </ul>
      )}
    </section>
  );
}

interface ChecksDraftDialogProps {
  draft: ChecksDraft;
  onAnswer: (isAccepted: boolean) => void;
}

/** Checks and captures of the assistant, in words, next to what the request has. */
export function ChecksDraftDialog({ draft, onAnswer }: ChecksDraftDialogProps) {
  const { requestName, checks, captures, present } = draft;
  return (
    <Dialog
      isOpen
      onClose={() => onAnswer(false)}
      title="Add what the assistant proposes?"
      size="xl"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        <p className="text-text-primary m-0 text-sm break-words">
          For the request {shownScript(requestName)}. What is there already stays as it is.
        </p>
        <Entries title="To be added" testId="http-draft-new" checks={checks} captures={captures} />
        <Entries title="There already" testId="http-draft-present" {...present} />
      </Dialog.Body>
      <Dialog.Footer>
        <Button autoFocus data-testid="http-draft-cancel" onClick={() => onAnswer(false)}>
          Cancel
        </Button>
        <Button variant="primary" data-testid="http-draft-accept" onClick={() => onAnswer(true)}>
          Add
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
