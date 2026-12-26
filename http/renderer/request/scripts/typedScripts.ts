import { isBlankScript } from '@ext/http/shared/scripts/scriptTexts';

/**
 * Which scripts the user typed in this window, by what the editor said of each change. What another device, a file, a
 * folder or the assistant put into a request is not the user's, nor is what they make of it: one letter typed into it
 * does not make the rest theirs. Such a text stays from elsewhere until it is allowed, however it comes back: the
 * editor reports an undo like typing.
 */

/** By editor, the last texts typed in it. A change can still be based on one before the last. */
const typed = new Map<string, readonly string[]>();
const KEPT_PER_EDITOR = 20;

/** Texts from elsewhere that were changed here, and what was made of them, each with the script it was made of. */
const foreign = new Map<string, string>();
const KEPT_FOREIGN = 1000;

const withPlainLineEnds = (text: string): string =>
  text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/** An editor evens out line ends, and also reports a text that was put into it from outside. */
export const isSameScript = (a: string, b: string): boolean =>
  a === b || withPlainLineEnds(a) === withPlainLineEnds(b);

const isTyped = (text: string): boolean => [...typed.values()].some(texts => texts.includes(text));

/** The script from elsewhere that a text is or was made of. `undefined` when the user typed all of it. */
export function originOf(text: string): string | undefined {
  if (isBlankScript(text)) return undefined;
  const plain = withPlainLineEnds(text);
  return foreign.get(plain) ?? (isTyped(plain) ? undefined : text);
}

function keepForeign(text: string, origin: string): void {
  const plain = withPlainLineEnds(text);
  foreign.delete(plain);
  foreign.set(plain, origin);
  const [oldest] = foreign.keys();
  if (foreign.size > KEPT_FOREIGN && oldest !== undefined) foreign.delete(oldest);
}

function keepTyped(editor: string, text: string): void {
  const plain = withPlainLineEnds(text);
  const others = (typed.get(editor) ?? []).filter(other => other !== plain);
  typed.set(editor, [plain, ...others].slice(0, KEPT_PER_EDITOR));
}

/** Notes a change the user made in an editor. `editor` names it: the request, and which of its scripts. */
export function noteTyped(editor: string, before: string, after: string): void {
  const origin = originOf(before);
  if (origin !== undefined) keepForeign(before, origin);
  if (isBlankScript(after)) return;
  const plain = withPlainLineEnds(after);
  if (foreign.has(plain)) return;
  if (origin === undefined) keepTyped(editor, after);
  else if (!isTyped(plain)) keepForeign(after, origin);
}

/** For scripts that were allowed: what is made of them from now on is made of them, and not of what they were made of. */
export function forgetOrigins(texts: readonly string[]): void {
  for (const text of texts) foreign.delete(withPlainLineEnds(text));
}

/**
 * For a script the assistant wrote. It is asked about before it runs, whatever was typed here before, and so is what an
 * undo, a redo or an edit makes of it.
 */
export const noteForeign = (text: string): void => keepForeign(text, text);
