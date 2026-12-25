import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import { Button, Dialog } from '@host/renderer/ui';
import type { ReviewedScript, ReviewPurpose, ScriptReview } from './scriptReview.store';
import { shownScript } from './shownScript';

const TEXTS: Record<ReviewPurpose, { title: string; intro: string; confirm: string }> = {
  send: {
    title: 'Allow the scripts of this request?',
    intro: 'This request has scripts that you have not allowed on this device.',
    confirm: 'Allow and send'
  },
  run: {
    title: 'Allow the scripts of this run?',
    intro: 'Requests of this run have scripts that you have not allowed on this device.',
    confirm: 'Allow and run'
  }
};

const lineCount = (text: string): string => {
  const count = text.split('\n').length;
  return `${count.toLocaleString('en')} ${count === 1 ? 'line' : 'lines'}`;
};

function ScriptToRead({ script: { phase, text, requestNames } }: { script: ReviewedScript }) {
  const shown = shownScript(text);
  const label = SCRIPT_PHASE_LABELS[phase];
  const names = requestNames.map(name => name || 'Untitled').join(', ');
  return (
    <section className="flex flex-col gap-1" data-testid="http-script-to-read">
      <h3 className="text-text-primary m-0 text-sm font-semibold break-words">{names}</h3>
      <p className="text-text-secondary m-0 text-xs">
        {label}, {lineCount(shown)}, {text.length.toLocaleString('en')} characters
      </p>
      {/* Whole and wrapped, so that nothing is out of sight in a box of its own. */}
      <pre
        role="region"
        tabIndex={0}
        aria-label={`${label}, ${names}`}
        className="border-border-subtle bg-bg-surface m-0 shrink-0 rounded-md border p-2 font-mono text-xs break-all whitespace-pre-wrap"
      >
        {shown}
      </pre>
    </section>
  );
}

/** Scripts that came from somewhere else, to be read before they run. */
export function ScriptReviewDialog({ review }: { review: ScriptReview }) {
  const { purpose, scripts, answer } = review;
  const { title, intro, confirm } = TEXTS[purpose];
  return (
    <Dialog
      isOpen
      onClose={() => answer(false)}
      title={title}
      size="xl"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        <div className="text-text-secondary flex flex-col gap-2 text-sm">
          <p className="text-text-primary m-0">
            {intro} They can be from a shared collection, a folder or another device. Read them
            before you allow them.
          </p>
          <p className="m-0">
            A script can change its request, read the reply, and read and set variables. It sees the
            names of your secrets, not their values, but it can put a secret into the request by its
            name. It has no access to files, and no network of its own.
          </p>
        </div>
        {scripts.map(script => (
          <ScriptToRead key={`${script.phase}:${script.text}`} script={script} />
        ))}
      </Dialog.Body>
      <Dialog.Footer>
        <Button autoFocus data-testid="http-scripts-cancel" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button variant="warning" data-testid="http-scripts-allow" onClick={() => answer(true)}>
          {confirm}
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
