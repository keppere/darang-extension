// ──────────────────────────────────────────────
// mongoScalars.ts: checked constructors for scalar values. Each returns undefined for text that is not such a value;
// the EJSON reader and the shell parser add their own position to the error.
// ──────────────────────────────────────────────

import type { MongoValue } from './mongoValue';

const INTEGER_RE = /^-?(?:0|[1-9]\d*)$/;
const DOUBLE_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DECIMAL_RE = /^[+-]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d{1,9}))?$/;
const SPECIAL_NUMBERS: ReadonlySet<string> = new Set(['NaN', 'Infinity', '-Infinity']);

const LONG_LIMIT = 2n ** 63n;
const INT_LIMIT = 2 ** 31;
const UINT32_LIMIT = 2 ** 32;
/** The furthest a JavaScript `Date` reaches, in milliseconds. */
const DATE_LIMIT = 8.64e15;

const DECIMAL_DIGITS = 34;
const DECIMAL_MAX_EXPONENT = 6111;
const DECIMAL_MIN_EXPONENT = -6176;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The options BSON knows for a regular expression, in the order it wants them. */
const REGEX_OPTIONS = 'ilmsux';

function isIntegerText(text: string): boolean {
  return INTEGER_RE.test(text) && text !== '-0';
}

function isLongText(text: string): boolean {
  // Longest: a minus sign and 19 digits. Checked first, so a huge text is never made into a BigInt.
  if (text.length > 20 || !isIntegerText(text)) return false;
  const value = BigInt(text);
  return value >= -LONG_LIMIT && value < LONG_LIMIT;
}

export function intValue(text: string): MongoValue | undefined {
  if (text.length > 11 || !isIntegerText(text)) return undefined;
  const value = Number(text);
  return value >= -INT_LIMIT && value < INT_LIMIT ? { kind: 'int', text } : undefined;
}

export function longValue(text: string): MongoValue | undefined {
  return isLongText(text) ? { kind: 'long', text } : undefined;
}

/** A double from its number: `1.0` and `-0.0` keep the point that tells them from integers. */
export function doubleValue(value: number): MongoValue {
  if (Object.is(value, -0)) return { kind: 'double', text: '-0.0' };
  const text = String(value);
  return { kind: 'double', text: /^-?\d+$/.test(text) ? `${text}.0` : text };
}

export function doubleFromText(text: string): MongoValue | undefined {
  return SPECIAL_NUMBERS.has(text) || DOUBLE_RE.test(text) ? { kind: 'double', text } : undefined;
}

/** Refuses a number that Decimal128 could only hold rounded. */
export function decimalValue(text: string): MongoValue | undefined {
  if (SPECIAL_NUMBERS.has(text)) return { kind: 'decimal', text };
  const match = DECIMAL_RE.exec(text);
  if (!match) return undefined;
  const fraction = match[2] ?? match[3] ?? '';
  const digits = `${match[1] ?? ''}${fraction}`.replace(/^0+/, '');
  if (digits === '') return { kind: 'decimal', text };
  const significant = digits.replace(/0+$/, '');
  const exponent = Number(match[4] ?? 0) - fraction.length;
  const highestExponent = exponent + digits.length - significant.length;
  const fits =
    significant.length <= DECIMAL_DIGITS &&
    highestExponent >= DECIMAL_MIN_EXPONENT &&
    highestExponent + significant.length <= DECIMAL_MAX_EXPONENT + DECIMAL_DIGITS;
  return fits ? { kind: 'decimal', text } : undefined;
}

export function dateValue(ms: string): MongoValue | undefined {
  return isLongText(ms) ? { kind: 'date', ms } : undefined;
}

/** ISO text of a date, or undefined for one a JavaScript `Date` cannot hold. */
export function isoDateText(ms: string): string | undefined {
  const value = Number(ms);
  return Math.abs(value) <= DATE_LIMIT ? new Date(value).toISOString() : undefined;
}

export function objectIdValue(hex: string): MongoValue | undefined {
  return /^[0-9a-f]{24}$/i.test(hex) ? { kind: 'objectId', hex: hex.toLowerCase() } : undefined;
}

export function binaryValue(base64: string, subtype: number): MongoValue | undefined {
  if (!Number.isInteger(subtype) || subtype < 0 || subtype > 255) return undefined;
  return isBase64(base64) ? { kind: 'binary', base64, subtype } : undefined;
}

function isBase64(text: string): boolean {
  if (text.length % 4 !== 0) return false;
  // One search for a wrong character: a pattern that matches the whole text backtracks per character on 16 MB of it.
  return !/[^A-Za-z0-9+/]/.test(text.slice(0, text.length - base64Padding(text)));
}

function base64Padding(text: string): number {
  if (text.endsWith('==')) return 2;
  return text.endsWith('=') ? 1 : 0;
}

export function base64ByteLength(text: string): number {
  return (text.length / 4) * 3 - base64Padding(text);
}

export function base64ToHex(base64: string): string {
  const bits = [...base64.slice(0, base64.length - base64Padding(base64))]
    .map(char => BASE64_ALPHABET.indexOf(char).toString(2).padStart(6, '0'))
    .join('');
  let hex = '';
  for (let at = 0; at + 8 <= bits.length; at += 8) {
    hex += parseInt(bits.slice(at, at + 8), 2)
      .toString(16)
      .padStart(2, '0');
  }
  return hex;
}

export function hexToBase64(hex: string): string {
  const bits = [...hex].map(char => parseInt(char, 16).toString(2).padStart(4, '0')).join('');
  let base64 = '';
  for (let at = 0; at < bits.length; at += 6) {
    base64 += BASE64_ALPHABET[parseInt(bits.slice(at, at + 6).padEnd(6, '0'), 2)];
  }
  return base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
}

export function regexValue(pattern: string, options: string): MongoValue | undefined {
  if (pattern.includes('\0')) return undefined;
  const known = [...options].every(option => REGEX_OPTIONS.includes(option));
  if (!known || new Set(options).size !== options.length) return undefined;
  return { kind: 'regex', pattern, options: [...options].sort().join('') };
}

export function timestampValue(seconds: number, increment: number): MongoValue | undefined {
  const valid = [seconds, increment].every(
    part => Number.isInteger(part) && part >= 0 && part < UINT32_LIMIT
  );
  return valid ? { kind: 'timestamp', seconds, increment } : undefined;
}
