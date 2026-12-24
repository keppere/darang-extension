// ──────────────────────────────────────────────
// fileEjson.ts: Extended JSON as files have it. Written canonical (the wire format of `mongoEjson.ts`) or relaxed, with
// plain numbers and readable dates. Read in every form that mongoexport and the drivers write, and plain JSON.
// ──────────────────────────────────────────────

import {
  EjsonError,
  fieldsOf,
  readEjson,
  RESERVED_KEYS,
  textOf,
  writeEjson,
  type JsonNode
} from '../mongoEjson';
import {
  binaryValue,
  dateValue,
  doubleFromText,
  doubleValue,
  intValue,
  isoDateText,
  longValue
} from '../mongoScalars';
import type { MongoObject, MongoValue } from '../mongoValue';

// ── Writing ──

/** Relaxed Extended JSON. An int, a long and a double all become a plain number, so their types are lost. */
export function writeRelaxedEjson(value: MongoValue): string {
  switch (value.kind) {
    case 'object':
      // The escape for reserved keys holds canonical values, which every reader of it knows.
      if (value.entries.some(([key]) => RESERVED_KEYS.has(key))) return writeEjson(value);
      return `{${value.entries
        .map(([key, field]) => `${JSON.stringify(key)}:${writeRelaxedEjson(field)}`)
        .join(',')}}`;
    case 'array':
      return `[${value.items.map(writeRelaxedEjson).join(',')}]`;
    case 'int':
    case 'long':
      return value.text;
    case 'double': {
      const number = Number(value.text);
      const plain = doubleValue(number);
      return Number.isFinite(number) && plain.kind === 'double' ? plain.text : writeEjson(value);
    }
    case 'date': {
      const iso = isoDateText(value.ms);
      return iso && /^\d{4}-/.test(iso) ? `{"$date":"${iso}"}` : writeEjson(value);
    }
    default:
      return writeEjson(value);
  }
}

// ── Reading ──

const ISO_DATE_RE =
  /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d\d):?(\d\d))?)?$/;

/** A date from ISO 8601 text, in UTC unless the text has an offset. Undefined for one that does not exist. */
export function isoDateValue(text: string): MongoValue | undefined {
  const match = ISO_DATE_RE.exec(text);
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(part => Number(part ?? 0));
  const date = new Date(0);
  // `Date.UTC` would read the years 0 to 99 as 1900 to 1999.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number((match[7] ?? '').slice(0, 3).padEnd(3, '0')));
  const isReal =
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  if (!isReal) return undefined;
  const offset = (Number(match[9] ?? 0) * 60 + Number(match[10] ?? 0)) * 60_000;
  return dateValue(String(date.getTime() - (match[8] === '-' ? -offset : offset)));
}

/** A number without a type: the smallest of int, long and double that holds it. */
export function plainNumberValue(text: string): MongoValue | undefined {
  return intValue(text) ?? longValue(text) ?? doubleFromText(text);
}

function foreignValue(node: JsonNode): MongoValue | undefined {
  if (node.type === 'number') return plainNumberValue(node.text);
  if (node.type !== 'object') return undefined;
  const [date] = fieldsOf(node.entries, ['$date']) ?? [];
  if (date?.type === 'string') return isoDateValue(date.text);
  if (date?.type === 'number') return dateValue(date.text);
  // Older versions of mongoexport write binary data this way.
  const [base64, subtype] = (fieldsOf(node.entries, ['$binary', '$type']) ?? []).map(textOf);
  if (base64 === undefined || !subtype || !/^[0-9a-f]{1,2}$/i.test(subtype)) return undefined;
  return binaryValue(base64, parseInt(subtype, 16));
}

export function readFileValue(text: string): MongoValue {
  return readEjson(text, foreignValue);
}

export function readFileDocument(text: string): MongoObject {
  const value = readFileValue(text);
  if (value.kind !== 'object') {
    throw new EjsonError(
      'A document in { } is expected here',
      text.length - text.trimStart().length
    );
  }
  return value;
}
