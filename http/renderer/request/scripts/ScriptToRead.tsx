import type { ReactNode } from 'react';
import { shownScript } from './shownScript';

const lineCount = (text: string): string => {
  const count = text.split('\n').length;
  return `${count.toLocaleString('en')} ${count === 1 ? 'line' : 'lines'}`;
};

export interface ScriptToReadProps {
  /** When it runs, or was meant to. */
  label: string;
  text: string;
  /** Of the requests that have it. */
  requestNames: readonly string[];
  action?: ReactNode;
}

/** A script from somewhere else, whole, for the user to read. */
export function ScriptToRead({ label, text, requestNames, action }: ScriptToReadProps) {
  const shown = shownScript(text);
  const names = requestNames.map(name => shownScript(name || 'Untitled')).join(', ');
  return (
    <section className="flex flex-col gap-1" data-testid="http-script-to-read">
      <h3 className="text-text-primary m-0 text-sm font-semibold break-words">{names}</h3>
      <div className="flex flex-wrap items-center gap-1">
        <p className="text-text-secondary m-0 text-xs">
          {label}, {lineCount(shown)}, {text.length.toLocaleString('en')} characters
        </p>
        {action}
      </div>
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
