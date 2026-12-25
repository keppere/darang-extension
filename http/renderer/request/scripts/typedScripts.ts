import { isBlankScript } from '@ext/http/shared/scripts/scriptTexts';

/**
 * The scripts the user typed in this window, by what the editor said of each change. What another device, a file, a
 * folder or the assistant put into a request is not in here, nor is what the user makes of such a script: one letter
 * typed into it does not make the rest of it theirs.
 */
interface TypedScript {
  text: string;
  /** The script from elsewhere it was made of. */
  origin?: string;
}

/** The last texts of each editor. A change can still be based on one before the last. */
const typed = new Map<string, readonly TypedScript[]>();
const KEPT_PER_EDITOR = 20;
/** By editor, the script from elsewhere that was emptied last: undoing that brings it back. */
const emptied = new Map<string, string>();

const withPlainLineEnds = (text: string): string =>
  text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/** An editor evens out line ends, and also reports a text that was put into it from outside. */
export const isSameScript = (a: string, b: string): boolean =>
  a === b || withPlainLineEnds(a) === withPlainLineEnds(b);

/** The script from elsewhere that a text is or was made of. `undefined` when the user typed all of it. */
export function originOf(text: string): string | undefined {
  if (isBlankScript(text)) return undefined;
  const known = [...typed.values()].flat().filter(entry => entry.text === text);
  if (known.length === 0) return text;
  return known.some(({ origin }) => origin === undefined) ? undefined : known[0].origin;
}

/** Notes a change the user made in an editor. `editor` names it: the request, and which of its scripts. */
export function noteTyped(editor: string, before: string, after: string): void {
  const origin = isBlankScript(before) ? emptied.get(editor) : originOf(before);
  if (isBlankScript(after)) {
    if (origin === undefined) emptied.delete(editor);
    else emptied.set(editor, origin);
    return;
  }
  // Undone: it is the script from elsewhere again.
  if (origin !== undefined && isSameScript(origin, after)) return;
  const others = (typed.get(editor) ?? []).filter(({ text }) => text !== after);
  typed.set(editor, [{ text: after, origin }, ...others].slice(0, KEPT_PER_EDITOR));
}

/** For scripts that were allowed: what is made of them from now on is the user's. */
export function forgetOrigins(texts: readonly string[]): void {
  for (const [editor, entries] of typed) {
    typed.set(
      editor,
      entries.map(entry => (texts.includes(entry.text) ? { text: entry.text } : entry))
    );
  }
}
