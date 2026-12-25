import type { ScriptLog } from '@ext/http/shared/scripts/script.types';
import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import type { HttpScriptReport } from '@ext/http/shared/send.types';

const LEVELS: Record<ScriptLog['level'], { word?: string; color: string }> = {
  log: { color: 'text-text-primary' },
  info: { word: 'Info', color: 'text-text-primary' },
  warn: { word: 'Warning', color: 'text-status-warning' },
  error: { word: 'Error', color: 'text-status-error' }
};

function LogLine({ level, text }: ScriptLog) {
  const { word, color } = LEVELS[level];
  return (
    <li className={`flex gap-2 ${color}`} data-testid="http-script-log">
      {word !== undefined && <span className="shrink-0 font-semibold">{word}</span>}
      <span className="min-w-0 break-words whitespace-pre-wrap">{text}</span>
    </li>
  );
}

function Report({ report: { phase, logs, notes, failure } }: { report: HttpScriptReport }) {
  const label = SCRIPT_PHASE_LABELS[phase];
  return (
    <section
      aria-label={label}
      className="border-border-subtle flex flex-col gap-1 border-b px-3 py-2 text-xs"
      data-testid={`http-script-report-${phase}`}
    >
      <h3 className="text-text-secondary m-0 text-xs font-semibold">{label}</h3>
      {failure && (
        <p className="text-status-error m-0 break-words">
          {failure.line === undefined ? 'It failed: ' : `It failed in line ${failure.line}: `}
          <span className="font-mono">{failure.message}</span>
        </p>
      )}
      {notes.map((note, index) => (
        // They never change while they are shown, and two can be the same. So with the logs.
        <p key={index} className="text-status-warning m-0 break-words">
          {note}
        </p>
      ))}
      {logs.length > 0 ? (
        <ul
          aria-label={`Log, ${label}`}
          tabIndex={0}
          className="m-0 max-h-80 list-none overflow-auto p-0 font-mono"
        >
          {logs.map((log, index) => (
            <LogLine key={index} {...log} />
          ))}
        </ul>
      ) : (
        <p className="text-text-muted m-0">It logged nothing.</p>
      )}
    </section>
  );
}

/** What the scripts of a request wrote, and why one failed. */
export function ScriptsPanel({ scripts }: { scripts: readonly HttpScriptReport[] }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-scripts">
      {scripts.map(report => (
        <Report key={report.phase} report={report} />
      ))}
    </div>
  );
}
