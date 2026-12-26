import type { HttpScripts } from '@ext/http/shared/collection.types';
import type { ScriptPhase } from './script.types';

export const SCRIPT_PHASE_LABELS: Readonly<Record<ScriptPhase, string>> = {
  before: 'Before the request',
  after: 'After the reply'
};

export const NOT_ALLOWED_TEXT =
  'The request has a script that nobody allowed on this device yet. Open the request and send it there to read and allow the script.';

export const isBlankScript = (code: string | undefined): code is undefined | '' =>
  code === undefined || code.trim() === '';

/** The texts of the scripts that would run. */
export const scriptTextsOf = ({ before, after }: HttpScripts = {}): string[] =>
  [before?.text, after?.text].filter((text): text is string => !isBlankScript(text));
