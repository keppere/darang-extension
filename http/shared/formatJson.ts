import { walkJson } from './jsonWalk';

const MAX_INDENT = 50;
/** Text of brackets alone grows many times over when each gets a line. */
export const MAX_FORMATTED_CHARS = 40_000_000;

/** Ends the formatting of a text that would pass `MAX_FORMATTED_CHARS`. */
export class TooLong extends Error {}

const INDENTS = Array.from({ length: MAX_INDENT + 1 }, (_, depth) => `\n${'  '.repeat(depth)}`);

/**
 * JSON with a line for each value, or `undefined` when it is no JSON or would become too long. Values are copied as they
 * are written. What is missing at the end of a text that was cut off stays missing.
 */
export function formatJson(text: string): string | undefined {
  const parts: string[] = [];
  let length = 0;
  const brackets: string[] = [];
  let isEmpty = true;
  let isAfterKey = false;
  let hasRoot = false;
  const add = (part: string): void => {
    parts.push(part);
    length += part.length;
    if (length > MAX_FORMATTED_CHARS) throw new TooLong();
  };
  const newLine = (): void => add(INDENTS[Math.min(brackets.length, MAX_INDENT)]);
  /** What goes before a value or a key. */
  const separate = (): void => {
    if (isAfterKey) {
      isAfterKey = false;
      return;
    }
    if (brackets.length === 0) {
      if (hasRoot) add('\n');
      hasRoot = true;
      return;
    }
    if (!isEmpty) add(',');
    newLine();
    isEmpty = false;
  };
  try {
    const end = walkJson(text, {
      open(kind) {
        separate();
        add(kind === 'object' ? '{' : '[');
        brackets.push(kind === 'object' ? '}' : ']');
        isEmpty = true;
      },
      close() {
        const bracket = brackets.pop() ?? '';
        if (!isEmpty) newLine();
        add(bracket);
        isEmpty = false;
      },
      key(start, stop) {
        separate();
        add(text.slice(start, stop));
        add(': ');
        isAfterKey = true;
      },
      scalar(start, stop) {
        separate();
        add(text.slice(start, stop));
      }
    });
    return end === 'invalid' || !hasRoot ? undefined : parts.join('');
  } catch (err) {
    if (err instanceof TooLong) return undefined;
    throw err;
  }
}
