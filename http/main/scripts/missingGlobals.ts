/** What scripts are written with elsewhere, and what a script here has nothing like. */
const MISSING =
  /^ReferenceError: '(?:fetch|XMLHttpRequest|WebSocket|require|module|exports|process|Buffer|setTimeout|setInterval|setImmediate)' is not defined$/;
const DYNAMIC_IMPORT = /^ReferenceError: could not load module /;

const HELP =
  'A script has no network, files, modules or timers. “What a script can use” in the Scripts part lists what it has.';

/** The interpreter's words for an error, with what helps when the script wants something that no script has. */
export function withHelp(text: string, line = ''): string {
  const isImport = text.startsWith('SyntaxError: ') && /^\s*import\b/.test(line);
  return isImport || MISSING.test(text) || DYNAMIC_IMPORT.test(text) ? `${text}. ${HELP}` : text;
}
