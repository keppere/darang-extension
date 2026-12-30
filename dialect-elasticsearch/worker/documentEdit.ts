import {
  isContainer,
  isJsonObject,
  numberText,
  parseExactJson
} from '@ext/dialect-elasticsearch/shared/exactJson';

/** The field types of an index by dotted name. */
export type FieldTypes = ReadonlyMap<string, string>;

/** The columns of a document row that are no fields of its source. */
export const METADATA_COLUMNS: ReadonlySet<string> = new Set([
  '_id',
  '_index',
  '_routing',
  '_score',
  '_seq_no',
  '_primary_term'
]);

/** A source field with the name of a metadata column is shown under this prefix. */
export const SOURCE_PREFIX = '_source.';

const NUMERIC_TYPES = new Set([
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long'
]);

/** Text in these is text, whatever it looks like. */
const TEXT_TYPES = new Set([
  'text',
  'match_only_text',
  'search_as_you_type',
  'semantic_text',
  'keyword',
  'constant_keyword',
  'wildcard',
  'version',
  'ip',
  'date',
  'date_nanos',
  'binary'
]);

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;
const LOOSE_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** A typed number with the digits it was typed with; text that is no number stays as it is, for the server to refuse. */
function typedNumber(text: string): unknown {
  const trimmed = text.trim();
  if (JSON_NUMBER.test(trimmed)) return parseExactJson(trimmed);
  if (!LOOSE_NUMBER.test(trimmed)) return text;
  const strict = trimmed
    .replace(/^\+/, '')
    .replace(/^(-?)0+(?=\d)/, '$1')
    .replace(/^(-?)\./, '$10.')
    .replace(/\.(?!\d)/, '');
  return parseExactJson(strict);
}

function parsedContainer(text: string): object | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    const parsed = parseExactJson(text);
    return isContainer(parsed) ? parsed : undefined;
  } catch {
    // Text that only begins like JSON.
    return undefined;
  }
}

/**
 * The numbers of an edited object or array as they are stored: the grid shows one beyond 2^53 as text, and `1.0` as `1`.
 */
function withStoredNumbers(edited: unknown, stored: unknown): unknown {
  const digits = numberText(stored);
  if (digits !== undefined) {
    const isSame = edited === digits || (typeof edited === 'number' && edited === Number(digits));
    return isSame ? stored : edited;
  }
  if (Array.isArray(edited)) {
    const before = Array.isArray(stored) ? stored : [];
    return edited.map((item, i) => withStoredNumbers(item, before[i]));
  }
  if (isJsonObject(edited) && isJsonObject(stored)) {
    return Object.fromEntries(
      Object.entries(edited).map(([key, item]) => [key, withStoredNumbers(item, stored[key])])
    );
  }
  return edited;
}

/** A grid value as the JSON of a field of this type. `stored` is what the document has there now. */
export function valueForField(value: unknown, type: string | undefined, stored?: unknown): unknown {
  if (value === null) return null;
  if (isContainer(value)) return withStoredNumbers(value, stored);

  if (type === 'boolean' || (!type && typeof stored === 'boolean')) {
    const text = String(value).trim().toLowerCase();
    // The checkbox of the grid gives 1 and 0.
    const truth =
      text === 'true' || text === '1' ? true : text === 'false' || text === '0' ? false : undefined;
    if (truth === undefined) return value;
    return typeof stored === 'string' ? String(truth) : truth;
  }

  if (typeof value !== 'string') return withStoredNumbers(value, stored);

  if (isContainer(stored) || !type || !TEXT_TYPES.has(type)) {
    const parsed = parsedContainer(value);
    if (parsed) return withStoredNumbers(parsed, stored);
  }
  const isNumber = NUMERIC_TYPES.has(type ?? '') || numberText(stored) !== undefined;
  // A document may hold the number of a numeric field as text, and then it goes on doing so.
  return isNumber && typeof stored !== 'string' ? typedNumber(value) : value;
}

/** Where a column is in a document: `a.b` is a field of that name, or `b` in the object `a`. */
function locate(
  document: Record<string, unknown>,
  name: string
): { parent: Record<string, unknown>; key: string } | undefined {
  if (Object.hasOwn(document, name)) return { parent: document, key: name };
  // Two of the objects can begin like the name: `a` and `a.b` for `a.b.c`. The one that has the field is meant.
  let missing: { parent: Record<string, unknown>; key: string } | undefined;
  for (const [key, child] of Object.entries(document)) {
    if (!name.startsWith(`${key}.`) || !isJsonObject(child)) continue;
    const rest = name.slice(key.length + 1);
    const place = locate(child, rest);
    if (place && Object.hasOwn(place.parent, place.key)) return place;
    missing ??= place ?? { parent: child, key: rest };
  }
  return missing;
}

function fieldOf(column: string): string | undefined {
  if (METADATA_COLUMNS.has(column)) return undefined;
  return column.startsWith(SOURCE_PREFIX) ? column.slice(SOURCE_PREFIX.length) : column;
}

/** Whether `shown` has every key of `stored`: a search can return a part of an object. */
function isWhole(shown: unknown, stored: unknown): boolean {
  if (Array.isArray(stored)) {
    return (
      Array.isArray(shown) &&
      shown.length === stored.length &&
      stored.every((item, i) => isWhole(shown[i], item))
    );
  }
  if (!isJsonObject(stored)) return true;
  return (
    isJsonObject(shown) &&
    Object.entries(stored).every(
      ([key, item]) => Object.hasOwn(shown, key) && isWhole(shown[key], item)
    )
  );
}

/**
 * Puts the changed columns into the stored document. Everything else stays as it is. `shown` is what the columns held in the
 * grid: an object of which it had only a part is not replaced, since the rest would be lost.
 */
export function applyChanges(
  document: Record<string, unknown>,
  changes: Record<string, unknown>,
  types: FieldTypes,
  shown?: Record<string, unknown>
): void {
  for (const [column, value] of Object.entries(changes)) {
    const field = fieldOf(column);
    if (field === undefined || value === undefined) continue;
    const { parent, key } = locate(document, field) ?? { parent: document, key: field };
    if (shown && !isWhole(shown[column], parent[key])) {
      throw new Error(
        `The result has only a part of "${field}", so saving it would lose the rest. Run a search that returns the whole field, and edit it there.`
      );
    }
    parent[key] = valueForField(value, types.get(field), parent[key]);
  }
}

/** The source of a new document. A column nobody filled is left out: the grid has those of every document it shows. */
export function newDocument(
  values: Record<string, unknown>,
  types: FieldTypes
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(values)) {
    const field = fieldOf(column);
    if (field === undefined || value === undefined || value === null) continue;
    document[field] = withMappedNumbers(valueForField(value, types.get(field)), field, types);
  }
  return document;
}

/** A copied object has its numbers beyond 2^53 as text: those of a numeric field become numbers again. */
function withMappedNumbers(value: unknown, field: string, types: FieldTypes): unknown {
  if (Array.isArray(value)) return value.map(item => withMappedNumbers(item, field, types));
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        withMappedNumbers(item, `${field}.${key}`, types)
      ])
    );
  }
  const isLongNumber = typeof value === 'string' && /^-?\d{16,}$/.test(value);
  return isLongNumber && NUMERIC_TYPES.has(types.get(field) ?? '') ? typedNumber(value) : value;
}
