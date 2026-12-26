import type { ImportedScript } from '@ext/http/shared/transfer/importResult';
import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import { CopyButton } from '@ext/http/renderer/response/CopyButton';
import { ScriptToRead } from './ScriptToRead';
import { shownScript } from './shownScript';

/** As the format of the file calls them. */
const LABELS: ReadonlyMap<string, string> = new Map([
  ['prerequest', SCRIPT_PHASE_LABELS.before],
  ['test', SCRIPT_PHASE_LABELS.after]
]);

interface ImportedScriptsProps {
  scripts: readonly ImportedScript[];
  /** The request, folder or collection they came with. */
  ownerName: string;
}

/** Scripts an import kept: to be read and copied, since what they are written for is not here. */
export function ImportedScripts({ scripts, ownerName }: ImportedScriptsProps) {
  if (scripts.length === 0) return null;
  return (
    <section
      aria-label="Scripts from the import"
      data-testid="http-imported-scripts"
      className="flex shrink-0 flex-col gap-2"
    >
      <h3 className="text-text-primary m-0 text-xs font-semibold">Scripts from the import</h3>
      <p className="text-text-secondary m-0 text-xs">
        They were written for another tool and do not run here. They are kept as text, for you to
        read and to rewrite.
      </p>
      {scripts.map(({ listen, text }, index) => {
        const label = LABELS.get(listen) ?? shownScript(listen);
        return (
          // Two of them can be the same.
          <ScriptToRead
            key={index}
            label={label}
            text={text}
            requestNames={[ownerName]}
            action={<CopyButton label={`Copy the script: ${label}`} read={() => text} />}
          />
        );
      })}
    </section>
  );
}
