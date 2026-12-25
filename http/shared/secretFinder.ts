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

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** `4A` as `4[aA]`. */
const anyCaseHex = (hex: string): string =>
  hex.replace(/[a-f]/gi, digit => `[${digit.toLowerCase()}${digit.toUpperCase()}]`);

/** `%2F`, also as `%252F` in an address that is a parameter of another one. */
const percentByte = (hex: string): string => `%(?:25)*${anyCaseHex(hex)}`;

/** Raw or percent-encoded, decided per character, since encoders differ in what they leave alone. */
function percentPattern(value: string): string {
  const encoder = new TextEncoder();
  return [...value]
    .map(character => {
      const bytes = [...encoder.encode(character)]
        .map(byte => percentByte(byte.toString(16).padStart(2, '0')))
        .join('');
      return `(?:${bytes}|${escapeRegExp(character)}${character === ' ' ? '|\\+' : ''})`;
    })
    .join('');
}

/** As it stands inside a JSON string, also when the writer escapes more than it must. */
function jsonPattern(value: string): string {
  return [...value]
    .map(character => {
      // A character beyond U+FFFF is escaped as two units, or stands there whole.
      const code = character
        .split('')
        .map(unit => `\\\\u${anyCaseHex(unit.charCodeAt(0).toString(16).padStart(4, '0'))}`)
        .join('');
      const escaped = JSON.stringify(character).slice(1, -1);
      const slash = character === '/' ? '|\\\\/' : '';
      return `(?:${escapeRegExp(escaped)}|${code}${slash})`;
    })
    .join('');
}

const base64Pattern = (core: string): string =>
  core
    .split('')
    .map(character => {
      if (character === '+') return `(?:[+-]|${percentByte('2b')})`;
      if (character === '/') return `(?:[/_]|\\\\/|${percentByte('2f')})`;
      return character === '=' ? `(?:=|${percentByte('3d')})` : character;
    })
    .join('');

/**
 * Base64 of a longer text that holds the value. Where the value starts within a group of three bytes decides how it
 * looks, so there are three forms. The characters it shares with its neighbours are taken along.
 */
function base64Patterns(value: string): string[] {
  const bytes = new TextEncoder().encode(value);
  const patterns: string[] = [];
  for (const offset of [0, 1, 2]) {
    const padded = new Uint8Array(offset + bytes.length);
    padded.set(bytes, offset);
    const encoded = bytesToBase64(padded);
    const core = encoded.slice(
      Math.ceil((offset * 8) / 6),
      Math.floor(((offset + bytes.length) * 8) / 6)
    );
    if (core.length >= MIN_BASE64_LENGTH) {
      const shared = '[A-Za-z0-9+/_-]?';
      const before = offset === 0 ? '' : shared;
      const after = padded.length % 3 === 0 ? '' : shared;
      patterns.push(`${before}${base64Pattern(core)}${after}`);
    } else if (offset === 0) {
      patterns.push(base64Pattern(encoded));
    }
  }
  return patterns;
}

/**
 * Finds secrets by value: raw, percent-encoded, escaped in JSON, and in Base64, alone or within a longer text. A value
 * of one or two characters is found too, so it can hide more than the secret.
 */
export function createSecretFinder(secrets: readonly SecretValue[]): SecretFinder {
  const patterns = secrets
    .filter(({ value }) => value !== '')
    .flatMap(({ name, value }) =>
      [...new Set([percentPattern(value), jsonPattern(value), ...base64Patterns(value)])].map(
        source => ({ name, expression: new RegExp(source, 'g') })
      )
    );
  return text => {
    const spans: SecretSpan[] = [];
    for (const { name, expression } of patterns) {
      for (const match of text.matchAll(expression)) {
        spans.push({ start: match.index, end: match.index + match[0].length, names: [name] });
      }
    }
    return withSpans(text, spans);
  };
}

export const maskSecrets = (text: string, findSecrets: SecretFinder): string =>
  maskMarked(findSecrets(text));
