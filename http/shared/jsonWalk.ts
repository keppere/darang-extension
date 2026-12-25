import { SECRET_MASK } from './markedText';

/** What a walk through a JSON text meets. Offsets are into the text; a string's include its quotes. */
export interface JsonVisitor {
  open(kind: 'object' | 'array', start: number): void;
  close(end: number): void;
  key(start: number, end: number): void;
  scalar(start: number, end: number): void;
}

/** `cut-off`: right as far as it goes, but it ends too early. */
export type JsonWalkEnd = 'complete' | 'cut-off' | 'invalid';

const MASK_CHARACTER = SECRET_MASK[0];
type Expected = 'value' | 'value-or-end' | 'key' | 'key-or-end' | 'colon' | 'comma-or-end';

const NUMBER_OR_WORD = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

const isSpace = (code: number): boolean =>
  code === 32 || code === 10 || code === 13 || code === 9 || code === 0xfeff;

/** Past the closing quote, or -1. */
function endOfString(text: string, start: number): number {
  let quote = text.indexOf('"', start + 1);
  while (quote !== -1) {
    let backslashes = 0;
    while (text.charCodeAt(quote - 1 - backslashes) === 92) backslashes++;
    if (backslashes % 2 === 0) return quote + 1;
    quote = text.indexOf('"', quote + 1);
  }
  return -1;
}

const isDelimiter = (code: number): boolean =>
  isSpace(code) ||
  code === 44 ||
  code === 58 ||
  code === 91 ||
  code === 93 ||
  code === 123 ||
  code === 125 ||
  code === 34;

function endOfWord(text: string, start: number): number {
  let end = start + 1;
  while (end < text.length && !isDelimiter(text.charCodeAt(end))) end++;
  return end;
}

/**
 * Walks through a JSON text without building anything, so numbers keep all their digits and repeated keys stay. A masked
 * secret counts as a value, and several texts one after another (one per line) are taken too.
 */
export function walkJson(text: string, visitor: JsonVisitor): JsonWalkEnd {
  const isObject: boolean[] = [];
  let expected = 'value' as Expected;
  let position = 0;
  const afterValue = (): void => {
    expected = isObject.length === 0 ? 'value' : 'comma-or-end';
  };
  while (position < text.length) {
    const code = text.charCodeAt(position);
    if (isSpace(code)) {
      position++;
      continue;
    }
    const takesValue = expected === 'value' || expected === 'value-or-end';
    switch (code) {
      case 123: // {
      case 91: // [
        if (!takesValue) return 'invalid';
        visitor.open(code === 123 ? 'object' : 'array', position);
        isObject.push(code === 123);
        expected = code === 123 ? 'key-or-end' : 'value-or-end';
        position++;
        break;
      case 125: // }
      case 93: {
        const mayEnd =
          expected === 'comma-or-end' ||
          expected === (code === 125 ? 'key-or-end' : 'value-or-end');
        if (!mayEnd || isObject.pop() !== (code === 125)) return 'invalid';
        position++;
        visitor.close(position);
        afterValue();
        break;
      }
      case 44: // ,
        if (expected !== 'comma-or-end') return 'invalid';
        expected = isObject.at(-1) ? 'key' : 'value';
        position++;
        break;
      case 58: // :
        if (expected !== 'colon') return 'invalid';
        expected = 'value';
        position++;
        break;
      case 34: {
        const isKey = expected === 'key' || expected === 'key-or-end';
        if (!isKey && !takesValue) return 'invalid';
        const end = endOfString(text, position);
        if (end === -1) return 'cut-off';
        if (isKey) {
          visitor.key(position, end);
          expected = 'colon';
        } else {
          visitor.scalar(position, end);
          afterValue();
        }
        position = end;
        break;
      }
      default: {
        const end = endOfWord(text, position);
        const word = text.slice(position, Math.min(end, position + 400));
        const isMasked = word.includes(MASK_CHARACTER);
        if (!isMasked && !NUMBER_OR_WORD.test(word)) {
          return end === text.length && takesValue && isObject.length > 0 ? 'cut-off' : 'invalid';
        }
        if (!takesValue) return 'invalid';
        visitor.scalar(position, end);
        afterValue();
        position = end;
      }
    }
  }
  return isObject.length === 0 && expected === 'value' ? 'complete' : 'cut-off';
}
