/**
 * Terminal escape sequences an application writes into its log: colours and styles (`ESC[31m`), cursor and erase
 * controls (`ESC[2K`), and operating-system commands such as a window title or a link (`ESC]…BEL`). A log view is
 * not a terminal, so they are removed rather than shown as `␛[31m`.
 */
// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** `text` without terminal escape sequences. */
export function stripAnsi(text: string): string {
  return text.includes('\u001b') ? text.replace(ESCAPES, '') : text;
}
