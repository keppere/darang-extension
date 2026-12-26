import type { SecretValue } from './environment';
import {
  bytesToBase64,
  maskMarked,
  withSpans,
  type MarkedText,
  type SecretSpan
} from './markedText';

/** Marks the secrets in text we did not build: a reply, an error, a redirect's address. */
export type SecretFinder = (text: string) => MarkedText;

/** A shorter piece of Base64 turns up in ordinary text all the time. */
const MIN_BASE64_LENGTH = 4;

/** V8 runs out of stack on one expression for a few thousand characters, and its error quotes the expression. */
const CHARACTERS_PER_EXPRESSION = 250;
const MAX_CHARACTERS_PER_EXPRESSION = 1000;
/** More than any way to write an `&` in HTML has after it. */
const CHARACTERS_AFTER_AMPERSAND = 12;

/** One form of a secret: an expression for each character of it. */
interface SecretForm {
  characters: string[];
  /** Base64 shares the character before or after with its neighbour. */
  sharesStart?: boolean;
  sharesEnd?: boolean;
}

/** Finds one form of a secret, from `from` on. */
type FindForm = (text: string, from: number) => { start: number; end: number } | undefined;

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** `4A` as `4[aA]`. */
const anyCaseHex = (hex: string): string =>
  hex.replace(/[a-f]/gi, digit => `[${digit.toLowerCase()}${digit.toUpperCase()}]`);

/** `%2F`, also as `%252F` in an address that is a parameter of another one. */
const percentByte = (hex: string): string => `%(?:25)*${anyCaseHex(hex)}`;

/** Raw or percent-encoded, decided per character, since encoders differ in what they leave alone. */
function percentForm(value: string): string[] {
  const encoder = new TextEncoder();
  return [...value].map(character => {
    const bytes = [...encoder.encode(character)]
      .map(byte => percentByte(byte.toString(16).padStart(2, '0')))
      .join('');
    return `(?:${bytes}|${escapeRegExp(character)}${character === ' ' ? '|\\+' : ''})`;
  });
}

/** JSON in a string of other JSON, as a server repeats a body it got. Each string escapes the one within it again. */
const JSON_DEPTHS = [1, 2, 3, 4];
const MAX_JSON_DEPTH = 4;

/** Characters that no writer of JSON has to escape. One that escapes them all is found by the greatest depth. */
const NEVER_ESCAPED = /^[\w .~-]*$/;

const escapedInJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** As it stands inside a JSON string that is `depth` strings deep, also when the writer escapes more than it must. */
function jsonForm(value: string, depth: number): string[] {
  const doubled = 2 ** depth;
  const backslashes = (from: number, to = from): string => `\\\\{${from},${to}}`;
  return [...value].map(character => {
    // A character beyond U+FFFF is escaped as two units, or stands there whole.
    const code = character
      .split('')
      .map(unit => {
        const hex = unit.charCodeAt(0).toString(16).padStart(4, '0');
        return `${backslashes(1, doubled / 2)}u${anyCaseHex(hex)}`;
      })
      .join('');
    if (character === '\\') return `(?:${backslashes(doubled)}|${code})`;
    if (character === '"') return `(?:${backslashes(doubled - 1)}"|${code})`;
    if (character === '/') {
      // Some writers escape it. Which of them did decides the number.
      return `(?:${backslashes(0, doubled - 1)}\\/|${code})`;
    }
    const escaped = escapedInJson(character);
    // Two ways to match the same text would double the work with each character.
    if (escaped.startsWith('\\u')) return code;
    if (escaped === character) return `(?:${escapeRegExp(character)}|${code})`;
    // A line break is a backslash and an `n`.
    return `(?:${backslashes(doubled / 2)}${escapeRegExp(escaped.slice(1))}|${code})`;
  });
}

const HTML_NAMES: Readonly<Record<string, string>> = {
  '&': 'amp',
  '<': 'lt',
  '>': 'gt',
  '"': 'quot',
  "'": 'apos'
};

/** As an HTML or XML page repeats it, such as an error page. Escaped twice, `&quot;` is `&amp;quot;`. */
const htmlForm = (value: string): string[] =>
  [...value].map(character => {
    const raw = escapeRegExp(character);
    if (/[\w ]/.test(character)) return raw;
    const code = character.codePointAt(0) ?? 0;
    const name = HTML_NAMES[character];
    const numbers = `#0*${code}|#[xX]0*${anyCaseHex(code.toString(16))}`;
    return `(?:&(?:amp;)*(?:${name ? `${name}|` : ''}${numbers});|${raw})`;
  });

const base64Form = (core: string): string[] =>
  core.split('').map(character => {
    if (character === '+') return `(?:[+-]|${percentByte('2b')})`;
    if (character === '/') return `(?:\\\\{0,${2 ** MAX_JSON_DEPTH - 1}}/|_|${percentByte('2f')})`;
    return character === '=' ? `(?:=|${percentByte('3d')})` : character;
  });

/**
 * Base64 of a longer text that holds the value. Where the value starts within a group of three bytes decides how it
 * looks, so there are three forms. The characters it shares with its neighbours are taken along.
 */
function base64Forms(value: string): SecretForm[] {
  const bytes = new TextEncoder().encode(value);
  const forms: SecretForm[] = [];
  for (const offset of [0, 1, 2]) {
    const padded = new Uint8Array(offset + bytes.length);
    padded.set(bytes, offset);
    const encoded = bytesToBase64(padded);
    const core = encoded.slice(
      Math.ceil((offset * 8) / 6),
      Math.floor(((offset + bytes.length) * 8) / 6)
    );
    if (core.length >= MIN_BASE64_LENGTH) {
      forms.push({
        characters: base64Form(core),
        sharesStart: offset !== 0,
        sharesEnd: padded.length % 3 !== 0
      });
    } else if (offset === 0) {
      forms.push({ characters: base64Form(encoded) });
    }
  }
  return forms;
}

/**
 * The expressions that find a form, one after the other. In a run of `2` and `5` after a `%` it is still open which of
 * them belong to an encoded `%`, and only one expression can go back on that: none ends there. It is the same soon
 * after an `&`, with `amp;`.
 */
function splitForm(characters: readonly string[]): string[] {
  const parts: string[] = [];
  let start = 0;
  let isInPercent = false;
  let ampersand = -Infinity;
  characters.forEach((character, index) => {
    isInPercent = character.endsWith('|%)') || (isInPercent && /\|[25]\)$/.test(character));
    if (character.endsWith('|&)')) ampersand = index;
    const isOpen = isInPercent || index - ampersand < CHARACTERS_AFTER_AMPERSAND;
    const end = index + 1;
    const length = end - start;
    const isFull = length >= (isOpen ? MAX_CHARACTERS_PER_EXPRESSION : CHARACTERS_PER_EXPRESSION);
    if (end === characters.length || isFull) {
      parts.push(characters.slice(start, end).join(''));
      start = end;
    }
  });
  return parts;
}

const BASE64_CHARACTER = /[A-Za-z0-9+/_-]/;

function formFinder({ characters, sharesStart, sharesEnd }: SecretForm): FindForm {
  const [first, ...rest] = splitForm(characters);
  const head = new RegExp(first, 'g');
  const tail = rest.map(source => new RegExp(source, 'y'));
  const endOfTail = (text: string, headEnd: number): number | undefined => {
    let end = headEnd;
    for (const expression of tail) {
      expression.lastIndex = end;
      if (!expression.test(text)) return undefined;
      end = expression.lastIndex;
    }
    return end;
  };
  return (text, from) => {
    head.lastIndex = from;
    for (let match = head.exec(text); match; match = head.exec(text)) {
      const end = endOfTail(text, head.lastIndex);
      if (end !== undefined) {
        const takesBefore =
          sharesStart && match.index > from && BASE64_CHARACTER.test(text[match.index - 1]);
        const takesAfter = sharesEnd && end < text.length && BASE64_CHARACTER.test(text[end]);
        return { start: match.index - (takesBefore ? 1 : 0), end: end + (takesAfter ? 1 : 0) };
      }
      head.lastIndex = match.index + 1;
    }
    return undefined;
  };
}

function formsOf(value: string): SecretForm[] {
  const depths = NEVER_ESCAPED.test(value) ? [MAX_JSON_DEPTH] : JSON_DEPTHS;
  const forms = [
    { characters: percentForm(value) },
    { characters: htmlForm(value) },
    ...depths.map(depth => ({ characters: jsonForm(value, depth) })),
    ...base64Forms(value)
  ];
  // A JSON body has it like this, and can be encoded whole.
  const escaped = escapedInJson(value);
  return escaped === value
    ? forms
    : [
        ...forms,
        { characters: percentForm(escaped) },
        { characters: htmlForm(escaped) },
        ...base64Forms(escaped)
      ];
}

/**
 * Finds secrets by value: raw, percent-encoded, escaped in JSON or HTML, and in Base64, alone or within a longer text. A value
 * of one or two characters is found too, so it can hide more than the secret.
 */
export function createSecretFinder(secrets: readonly SecretValue[]): SecretFinder {
  const finders = secrets
    .filter(({ value }) => value !== '')
    .flatMap(({ name, value }) => formsOf(value).map(form => ({ name, find: formFinder(form) })));
  return text => {
    const spans: SecretSpan[] = [];
    for (const { name, find } of finders) {
      for (let found = find(text, 0); found; found = find(text, found.end)) {
        spans.push({ ...found, names: [name] });
      }
    }
    return withSpans(text, spans);
  };
}

export const maskSecrets = (text: string, findSecrets: SecretFinder): string =>
  maskMarked(findSecrets(text));
