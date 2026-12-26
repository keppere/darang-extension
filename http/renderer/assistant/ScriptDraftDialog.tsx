import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import { Button, Dialog } from '@host/renderer/ui';
import { ScriptToRead } from '../request/scripts/ScriptToRead';
import type { ScriptDraft } from './drafts.store';

interface ScriptDraftDialogProps {
  draft: ScriptDraft;
  onAnswer: (isAccepted: boolean) => void;
}

/** A script of the assistant, to be read before it is saved. It is not allowed to run by that. */
export function ScriptDraftDialog({ draft, onAnswer }: ScriptDraftDialogProps) {
  const { requestName, phase, text, replaced } = draft;
  const label = SCRIPT_PHASE_LABELS[phase];
  const isReplacing = replaced !== undefined;
  return (
    <Dialog
      isOpen
      onClose={() => onAnswer(false)}
      title={isReplacing ? 'Replace the script of this request?' : 'Add a script to this request?'}
      size="xl"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        <p className="text-text-primary m-0 text-sm">
          The assistant wrote this script. {isReplacing && 'It replaces the one that is there. '}
          Saving it does not run it: Darang asks you to allow it the next time you send the request.
        </p>
        <ScriptToRead label={label} text={text} requestNames={[requestName]} />
        {isReplacing && (
          <div className="flex flex-col gap-1" data-testid="http-draft-replaced">
            <p className="text-text-primary m-0 text-sm font-semibold">This one is replaced</p>
            <ScriptToRead label={label} text={replaced} requestNames={[requestName]} />
          </div>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button autoFocus data-testid="http-draft-cancel" onClick={() => onAnswer(false)}>
          Cancel
        </Button>
        <Button variant="primary" data-testid="http-draft-accept" onClick={() => onAnswer(true)}>
          {isReplacing ? 'Replace' : 'Add'}
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
