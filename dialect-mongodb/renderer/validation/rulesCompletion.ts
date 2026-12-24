// ──────────────────────────────────────────────
// rulesCompletion.ts: what can come next at a place in the text of validation rules: the keywords of `$jsonSchema`, the
// names of BSON types, the fields of the collection, and outside a schema whatever a filter takes.
// ──────────────────────────────────────────────

import {
  closedEnd,
  completeQueryText,
  placeAt,
  type Completion,
  type CompletionItem,
  type Frame,
  type Word
} from '@ext/dialect-mongodb/shared/filterCompletion';
import { shellKey } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { QueryPath } from '@ext/dialect-mongodb/shared/schemaFields';

type Named = readonly (readonly [name: string, detail: string])[];

/** The keyword, what it does, and what its value starts as; `|` is where the cursor goes. */
const KEYWORDS: readonly (readonly [name: string, detail: string, value: string])[] = [
  ['bsonType', 'the BSON type, or a list of them', '"|"'],
  ['required', 'fields that must be there', '["|"]'],
  ['properties', 'rules for single fields', '{ | }'],
  ['enum', 'one of these values', '[|]'],
  ['items', 'rules for the items of an array', '{ | }'],
  ['minimum', 'the lowest number', '|'],
  ['maximum', 'the highest number', '|'],
  ['exclusiveMinimum', 'the minimum itself is too low', 'true|'],
  ['exclusiveMaximum', 'the maximum itself is too high', 'true|'],
  ['multipleOf', 'a multiple of this number', '|'],
  ['minLength', 'the shortest text', '|'],
  ['maxLength', 'the longest text', '|'],
  ['pattern', 'text that matches a regular expression', '"|"'],
  ['minItems', 'the fewest items', '|'],
  ['maxItems', 'the most items', '|'],
  ['uniqueItems', 'no item twice', 'true|'],
  ['additionalItems', 'items after those listed', 'false|'],
  ['additionalProperties', 'fields that are not named', 'false|'],
  ['patternProperties', 'rules for fields by a pattern of their name', '{ | }'],
  ['minProperties', 'the fewest fields', '|'],
  ['maxProperties', 'the most fields', '|'],
  ['dependencies', 'fields that need other fields', '{ | }'],
  ['allOf', 'meets all of these', '[{ | }]'],
  ['anyOf', 'meets at least one of these', '[{ | }]'],
  ['oneOf', 'meets exactly one of these', '[{ | }]'],
  ['not', 'does not meet this', '{ | }'],
  ['type', 'the JSON type; bsonType knows more', '"|"'],
  ['title', 'a name, shown with an error', '"|"'],
  ['description', 'a text, shown with an error', '"|"']
];

const BSON_TYPES: Named = [
  ['string', 'text'],
  ['int', '32-bit integer'],
  ['long', '64-bit integer'],
  ['double', 'floating point number'],
  ['decimal', '128-bit decimal'],
  ['number', 'any of the number types'],
  ['bool', 'true or false'],
  ['date', 'date and time'],
  ['objectId', 'ObjectId'],
  ['object', 'an object'],
  ['array', 'an array'],
  ['null', 'null'],
  ['binData', 'binary data, also a UUID'],
  ['regex', 'regular expression'],
  ['timestamp', 'internal timestamp'],
  ['javascript', 'code'],
  ['minKey', 'MinKey'],
  ['maxKey', 'MaxKey']
];

const JSON_TYPES: Named = [
  ['string', 'text'],
  ['number', 'any of the number types'],
  ['boolean', 'true or false'],
  ['object', 'an object'],
  ['array', 'an array'],
  ['null', 'null']
];

const TYPES_OF: ReadonlyMap<string | undefined, Named> = new Map([
  ['bsonType', BSON_TYPES],
  ['type', JSON_TYPES]
]);

/** What the innermost open bracket holds. `prefix` is the path of the fields in it: `address.`. */
type Role =
  | { readonly kind: 'filter' }
  | { readonly kind: 'schema' | 'schemas' | 'names' | 'required'; readonly prefix: string }
  | { readonly kind: 'types'; readonly types: Named };

const SCHEMA_UNDER: ReadonlySet<string> = new Set([
  'items',
  'not',
  'additionalProperties',
  'additionalItems'
]);
const SCHEMAS_UNDER: ReadonlySet<string> = new Set(['items', 'allOf', 'anyOf', 'oneOf']);
const NAMES_UNDER: ReadonlySet<string> = new Set([
  'properties',
  'patternProperties',
  'dependencies'
]);

function roleInside(role: Role, { bracket, under }: Frame): Role | undefined {
  const isObject = bracket === '{';
  switch (role.kind) {
    case 'filter':
      return under === '$jsonSchema' && isObject ? { kind: 'schema', prefix: '' } : role;
    case 'schema': {
      const { prefix } = role;
      if (under === undefined) return undefined;
      if (isObject && NAMES_UNDER.has(under)) return { kind: 'names', prefix };
      if (isObject && SCHEMA_UNDER.has(under)) return role;
      if (bracket !== '[') return undefined;
      if (SCHEMAS_UNDER.has(under)) return { kind: 'schemas', prefix };
      if (under === 'required') return { kind: 'required', prefix };
      const types = TYPES_OF.get(under);
      return types && { kind: 'types', types };
    }
    case 'schemas':
      return isObject ? { kind: 'schema', prefix: role.prefix } : undefined;
    case 'names':
      return isObject && under !== undefined
        ? { kind: 'schema', prefix: `${role.prefix}${under}.` }
        : undefined;
    default:
      return undefined;
  }
}

function roleAt(frames: readonly Frame[]): Role | undefined {
  let role: Role | undefined = { kind: 'filter' };
  for (const frame of frames.slice(1)) role = role && roleInside(role, frame);
  return role;
}

export function completeRulesText(
  text: string,
  cursor: number,
  paths: readonly QueryPath[]
): Completion | undefined {
  const place = placeAt(text, cursor);
  const top = place?.frames.at(-1);
  if (!place || !top) return undefined;
  const { frames, word } = place;
  const role = roleAt(frames);
  if (!role) return undefined;
  if (role.kind === 'filter') return withJsonSchema(text, cursor, paths, frames, word);
  const to = closedEnd(text, cursor, word);
  const items = itemsFor(role, top, word, paths, /^\s*:/.test(text.slice(to)));
  return items.length > 0 ? { from: word.from, to, items } : undefined;
}

function itemsFor(
  role: Exclude<Role, { kind: 'filter' }>,
  top: Frame,
  word: Word,
  paths: readonly QueryPath[],
  hasColon: boolean
): CompletionItem[] {
  switch (role.kind) {
    case 'schema':
      if (top.expects === 'key') return keywordItems(word, hasColon);
      return top.expects === 'value' ? quotedItems(TYPES_OF.get(top.key) ?? [], word) : [];
    case 'names':
      return top.expects === 'key'
        ? propertyItems(fieldsIn(role.prefix, paths), word, hasColon)
        : [];
    case 'required':
      return quotedItems(fieldsIn(role.prefix, paths), word, 'field');
    case 'types':
      return quotedItems(role.types, word);
    case 'schemas':
      return [];
    default:
      return role satisfies never;
  }
}

/** The fields right below a path. */
function fieldsIn(prefix: string, paths: readonly QueryPath[]): Named {
  return paths
    .filter(({ path }) => path.startsWith(prefix) && !path.slice(prefix.length).includes('.'))
    .map(({ path, types }) => [path.slice(prefix.length), types]);
}

/** Those that start with what was typed. One typed in full comes first, so that `object` never becomes `objectId`. */
function matching<T extends readonly [name: string, ...rest: string[]]>(
  known: readonly T[],
  { text }: Word
): T[] {
  const typed = text.toLowerCase();
  const starts = known.filter(([name]) => name.toLowerCase().startsWith(typed));
  const isFull = ([name]: T) => name.toLowerCase() === typed;
  return [...starts.filter(isFull), ...starts.filter(one => !isFull(one))];
}

function markedItem(
  label: string,
  detail: string,
  marked: string,
  kind: CompletionItem['kind'] = 'operator'
): CompletionItem {
  return { label, detail, kind, insert: marked.replace('|', ''), cursorAt: marked.indexOf('|') };
}

function keywordItems(word: Word, hasColon: boolean): CompletionItem[] {
  return matching(KEYWORDS, word).map(([name, detail, value]) =>
    markedItem(name, detail, hasColon ? `${name}|` : `${name}: ${value}`)
  );
}

function propertyItems(fields: Named, word: Word, hasColon: boolean): CompletionItem[] {
  return matching(fields, word).map(([name, types]) => {
    const key = shellKey(name);
    // The cursor is given apart, since a name can hold the mark.
    const before = hasColon ? key : `${key}: { bsonType: "`;
    return {
      label: name,
      detail: types,
      kind: 'field',
      insert: hasColon ? key : `${before}" }`,
      cursorAt: before.length
    };
  });
}

function quotedItems(
  names: Named,
  word: Word,
  kind: CompletionItem['kind'] = 'operator'
): CompletionItem[] {
  return matching(names, word).map(([name, detail]) => {
    const insert = JSON.stringify(name);
    return { label: name, detail, kind, insert, cursorAt: insert.length };
  });
}

/** Rules are a filter that documents must match, with `$jsonSchema` as one more operator. */
function withJsonSchema(
  text: string,
  cursor: number,
  paths: readonly QueryPath[],
  frames: readonly Frame[],
  word: Word
): Completion | undefined {
  const query = completeQueryText(text, cursor, paths, 'filter');
  const isOffered =
    frames.length === 1 &&
    frames[0].bracket === '{' &&
    frames[0].expects === 'key' &&
    !word.quote &&
    '$jsonSchema'.startsWith(word.text);
  if (!isOffered) return query;
  const schema = markedItem('$jsonSchema', 'the shape of a document', '$jsonSchema: { | }');
  return {
    from: word.from,
    to: closedEnd(text, cursor, word),
    items: [schema, ...(query?.items ?? [])]
  };
}
