// ──────────────────────────────────────────────
// valueDraft.ts: a value while it is typed: its type, chosen apart from its text, so that 5 stays an int64 or a
// decimal128 until the user picks another type.
// ──────────────────────────────────────────────

import type { MongoScriptProblem } from './mongoScript';
import { readValueText } from './mongoFilterText';
import {
  decimalValue,
  doubleFromText,
  doubleValue,
  intValue,
  isoDateText,
  longValue,
  objectIdValue
} from './mongoScalars';
import { prettyShellText, shellText } from './mongoShellText';
import {
  ENCRYPTED_BINARY_SUBTYPE,
  mongoBool,
  mongoString,
  type MongoValue,
  type MongoValueKind
} from './mongoValue';
import { kindLabel, typeLabel } from './valueText';

export interface ValueDraft {
  readonly kind: MongoValueKind;
  /** How `text` is written: as it is, or as one value in shell syntax. */
  readonly syntax: 'plain' | 'shell';
  readonly text: string;
}

export type ValueDraftResult =
  | { readonly ok: true; readonly value: MongoValue }
  | {
      readonly ok: false;
      readonly message: string;
      /** Where in the text, for a value in shell syntax. */
      readonly problem?: MongoScriptProblem;
    };

/** The types an editor offers; a field of another type keeps it. */
const OFFERED_KINDS: readonly MongoValueKind[] = [
  'string',
  'int',
  'long',
  'double',
  'decimal',
  'bool',
  'date',
  'objectId',
  'null',
  'object',
  'array',
  'binary',
  'regex',
  'timestamp'
];

const PLAIN_KINDS: ReadonlySet<MongoValueKind> = new Set([
  'string',
  'int',
  'long',
  'double',
  'decimal',
  'bool'
]);

const VALUELESS_KINDS: ReadonlySet<MongoValueKind> = new Set([
  'null',
  'undefined',
  'minKey',
  'maxKey'
]);

/** Null, undefined, MinKey and MaxKey: the type is the whole value. */
export function isValueless(kind: MongoValueKind): boolean {
  return VALUELESS_KINDS.has(kind);
}

export function offeredKinds(
  current: MongoValueKind
): readonly { readonly value: MongoValueKind; readonly label: string }[] {
  const kinds = OFFERED_KINDS.includes(current) ? OFFERED_KINDS : [current, ...OFFERED_KINDS];
  return kinds.map(kind => ({ value: kind, label: kindLabel(kind) }));
}

/** A text area turns CR LF into LF, so a text with a carriage return is edited as a quoted string. */
function needsQuotes(text: string): boolean {
  return text.includes('\r') || text.includes('\0');
}

export function draftOf(value: MongoValue): ValueDraft {
  const { kind } = value;
  switch (value.kind) {
    case 'string':
      return needsQuotes(value.value)
        ? { kind, syntax: 'shell', text: shellText(value) }
        : { kind, syntax: 'plain', text: value.value };
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
      return { kind, syntax: 'plain', text: value.text };
    case 'bool':
      return { kind, syntax: 'plain', text: String(value.value) };
    default:
      return { kind, syntax: 'shell', text: isValueless(kind) ? '' : prettyShellText(value) };
  }
}

export function readDraft({ kind, syntax, text }: ValueDraft): ValueDraftResult {
  if (kind === 'null' || kind === 'undefined' || kind === 'minKey' || kind === 'maxKey') {
    return { ok: true, value: { kind } };
  }
  if (syntax === 'plain') {
    const value = plainValue(kind, text);
    return value ? { ok: true, value } : { ok: false, message: plainProblem(kind) };
  }
  const isoDate = kind === 'date' ? isoDateDraft(text) : undefined;
  if (isoDate) return isoDate;
  const read = readValueText(text);
  if (!read.ok) return { ok: false, message: read.error.message, problem: read.error };
  if (read.value.kind !== kind) {
    const found = typeLabel(read.value);
    return {
      ok: false,
      message: `This is a value of type ${found}, not ${kindLabel(kind)}. Choose the type ${found} to save it.`
    };
  }
  return isEncrypted(read.value)
    ? { ok: false, message: 'Encrypted values cannot be written here.' }
    : { ok: true, value: read.value };
}

const DATE_HINT = 'Write a date as 2026-01-31T10:00:00Z or ISODate("2026-01-31T10:00:00Z").';

/** A date without its constructor, in quotes or not. Undefined for text that calls one, or that holds another value. */
function isoDateDraft(text: string): ValueDraftResult | undefined {
  const trimmed = text.trim();
  const [, , iso] = /^(["']?)(.*)\1$/s.exec(trimmed) ?? [];
  const value = iso === undefined ? undefined : isoDate(iso);
  if (value) return { ok: true, value };
  const isOther = trimmed.includes('(') || (readValueText(trimmed).ok && iso === trimmed);
  return isOther ? undefined : { ok: false, message: DATE_HINT };
}

/** ISO 8601 text as `ISODate` reads it: in UTC, unless it names a zone. */
function isoDate(text: string): MongoValue | undefined {
  const read = readValueText(`ISODate(${JSON.stringify(text)})`);
  return read.ok ? read.value : undefined;
}

function isEncrypted(value: MongoValue): boolean {
  return value.kind === 'binary' && value.subtype === ENCRYPTED_BINARY_SUBTYPE;
}

function plainValue(kind: MongoValueKind, text: string): MongoValue | undefined {
  const trimmed = text.trim();
  switch (kind) {
    case 'string':
      return mongoString(text);
    case 'int':
      return intValue(trimmed);
    case 'long':
      return longValue(trimmed);
    case 'double':
      return typedDouble(trimmed);
    case 'decimal':
      return decimalValue(trimmed);
    case 'bool':
      return trimmed === 'true' || trimmed === 'false' ? mongoBool(trimmed === 'true') : undefined;
    default:
      return undefined;
  }
}

/** As the nearest double, which is what would be stored; one too large for a double is refused. */
function typedDouble(text: string): MongoValue | undefined {
  if (!doubleFromText(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) || !/\d/.test(text) ? doubleValue(value) : undefined;
}

function plainProblem(kind: MongoValueKind): string {
  switch (kind) {
    case 'int':
      return 'Write a whole number from -2147483648 to 2147483647, or choose int64.';
    case 'long':
      return 'Write a whole number that fits in 64 bits.';
    case 'double':
      return 'Write a number such as 1.5 or 2e10, or NaN, Infinity or -Infinity.';
    case 'decimal':
      return 'Write a decimal number of at most 34 digits, such as 12.50.';
    default:
      return 'Write true or false.';
  }
}

// ── Another type ──

/** The draft as another type: the same value where that type can hold it exactly, else a start to write from. */
export function draftAs(draft: ValueDraft, kind: MongoValueKind, now: number): ValueDraft {
  if (draft.kind === kind) return draft;
  const read = readDraft(draft);
  const converted = convertedText(read.ok ? textOf(read.value) : draft.text.trim(), kind);
  return converted ? draftOf(converted) : startingDraft(kind, now);
}

/** What the value says without its type. */
function textOf(value: MongoValue): string {
  switch (value.kind) {
    case 'string':
    case 'symbol':
      return value.value;
    case 'double':
      return value.text.replace(/\.0$/, '');
    case 'int':
    case 'long':
    case 'decimal':
      return value.text;
    case 'objectId':
      return value.hex;
    case 'date':
      return isoDateText(value.ms) ?? '';
    default:
      return isValueless(value.kind) ? '' : shellText(value);
  }
}

function convertedText(text: string, kind: MongoValueKind): MongoValue | undefined {
  switch (kind) {
    case 'string':
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
    case 'bool':
      return plainValue(kind, text);
    case 'objectId':
      return objectIdValue(text);
    case 'date':
      return isoDate(text);
    default:
      return undefined;
  }
}

function startingDraft(kind: MongoValueKind, now: number): ValueDraft {
  switch (kind) {
    case 'string':
      return { kind, syntax: 'plain', text: '' };
    case 'bool':
      return { kind, syntax: 'plain', text: 'false' };
    case 'object':
      return { kind, syntax: 'shell', text: '{}' };
    case 'array':
      return { kind, syntax: 'shell', text: '[]' };
    case 'date':
      return { kind, syntax: 'shell', text: `ISODate("${new Date(now).toISOString()}")` };
    case 'objectId':
      return { kind, syntax: 'shell', text: 'ObjectId("")' };
    case 'binary':
      return { kind, syntax: 'shell', text: 'BinData(0, "")' };
    case 'regex':
      return { kind, syntax: 'shell', text: '/^/' };
    case 'timestamp':
      return { kind, syntax: 'shell', text: 'Timestamp({ t: 0, i: 0 })' };
    default:
      return PLAIN_KINDS.has(kind)
        ? { kind, syntax: 'plain', text: '0' }
        : { kind, syntax: 'shell', text: '' };
  }
}
