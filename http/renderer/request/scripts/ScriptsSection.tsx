import type { HttpScripts } from '@ext/http/shared/collection.types';
import type { ScriptPhase } from '@ext/http/shared/scripts/script.types';
import { scriptDeclarations } from '@ext/http/shared/scripts/scriptApi';
import { SCRIPT_EXAMPLES, withExample } from '@ext/http/shared/scripts/scriptExamples';
import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import type { ImportedScript } from '@ext/http/shared/transfer/importResult';
import { Button } from '@host/renderer/ui';
import { LazyTextBox } from '../LazyTextBox';
import { ImportedScripts } from './ImportedScripts';
import { isSameScript, noteTyped } from './typedScripts';

const EXPOSED_AS: Record<ScriptPhase, string> = {
  before: 'e2eHttpScriptBefore',
  after: 'e2eHttpScriptAfter'
};

function ScriptHelp({ phase }: { phase: ScriptPhase }) {
  return (
    <details className="shrink-0 text-xs" data-testid={`http-script-help-${phase}`}>
      <summary className="text-text-secondary cursor-pointer">What a script can use</summary>
      <ul className="text-text-secondary my-1 list-disc space-y-1 pl-5">
        <li>
          Write <code className="font-mono">await</code> before an async function. Without it, an
          error in it is not noticed.
        </li>
        <li>
          A script never sees the value of a secret. Write{' '}
          <code className="font-mono">{'{{name}}'}</code> where it goes in the request, and it is
          filled in afterwards.
        </li>
        <li>
          What <code className="font-mono">variables.set</code> saves is treated like a captured
          value: it is hidden in replies, and stays on this device.
        </li>
      </ul>
      <pre
        role="region"
        tabIndex={0}
        aria-label={`What a script can use, ${SCRIPT_PHASE_LABELS[phase]}`}
        className="border-border-subtle m-0 max-h-60 overflow-auto rounded-md border p-2 font-mono whitespace-pre-wrap"
      >
        {scriptDeclarations(phase)}
      </pre>
    </details>
  );
}

interface ScriptEditorProps {
  phase: ScriptPhase;
  text: string;
  /** Only for what the user did here. */
  onEdit: (text: string) => void;
  onSend: () => void;
}

function ScriptEditor({ phase, text, onEdit, onSend }: ScriptEditorProps) {
  const label = SCRIPT_PHASE_LABELS[phase];
  return (
    <section aria-label={label} className="flex min-h-48 shrink-0 grow flex-col gap-1.5">
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        <h3 className="text-text-primary m-0 mr-auto text-xs font-semibold">{label}</h3>
        <span className="text-text-muted text-xs">Add an example:</span>
        {SCRIPT_EXAMPLES[phase].map(example => (
          <Button
            key={example.label}
            size="sm"
            variant="ghost"
            onClick={() => onEdit(withExample(text, example))}
          >
            {example.label}
          </Button>
        ))}
      </div>
      <LazyTextBox
        label={label}
        language="javascript"
        value={text}
        onChange={next => {
          // The editor also reports a text that came from outside, once it shows it.
          if (!isSameScript(text, next)) onEdit(next);
        }}
        onSubmit={onSend}
        exposeAs={EXPOSED_AS[phase]}
      />
      <ScriptHelp phase={phase} />
    </section>
  );
}

export interface ScriptsSectionProps {
  requestId: string;
  requestName: string;
  scripts: HttpScripts | undefined;
  /** Those an import kept, which never run. */
  imported: readonly ImportedScript[];
  /** A WebSocket has no reply to run one after. */
  isSocket: boolean;
  onChange: (phase: ScriptPhase, text: string) => void;
  onSend: () => void;
}

/** The code of a request. What is typed here may run on this device without a question. */
export function ScriptsSection({
  requestId,
  requestName,
  scripts,
  imported,
  isSocket,
  onChange,
  onSend
}: ScriptsSectionProps) {
  const editorOf = (phase: ScriptPhase) => {
    const text = scripts?.[phase]?.text ?? '';
    return (
      <ScriptEditor
        phase={phase}
        text={text}
        onEdit={next => {
          noteTyped(`${requestId}/${phase}`, text, next);
          onChange(phase, next);
        }}
        onSend={onSend}
      />
    );
  };
  return (
    // As tall as what is in it, for the section around it to scroll: squeezed, one editor would lie over the other's help.
    <div className="flex shrink-0 grow flex-col gap-4">
      {editorOf('before')}
      {!isSocket && editorOf('after')}
      <ImportedScripts scripts={imported} ownerName={requestName} />
    </div>
  );
}
