// ──────────────────────────────────────────────
// changeRows.ts: what the list says about a change, and its details: what changed, the document and how it was before.
// ──────────────────────────────────────────────

import type { MongoChange, MongoChangePart } from '@ext/dialect-mongodb/shared/changes';
import {
  documentLines,
  type DocumentLine,
  type IsOpen
} from '@ext/dialect-mongodb/shared/documentRows';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  mongoObject,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import { sameMongoValue } from '@ext/dialect-mongodb/shared/mongoEjson';
import { clipText, previewText } from '@ext/dialect-mongodb/shared/valueText';
import type { ChangeEntry } from './changesState';

export type DetailRow = { readonly id: string } & (
  | { readonly kind: 'title'; readonly text: string }
  | { readonly kind: 'line'; readonly line: DocumentLine }
  | ({ readonly kind: 'field' } & ChangedField)
);

/** A field before a change and after it; absent where the document did not have it. */
interface ChangedField {
  readonly name: string;
  readonly before?: MongoValue;
  readonly after?: MongoValue;
  readonly isChanged: boolean;
}

interface Update {
  readonly set: MongoObject;
  readonly removed: readonly string[];
}

function updateOf({ updateEjson }: MongoChange): Update | undefined {
  if (updateEjson === undefined) return undefined;
  const update = readEjsonObject(updateEjson);
  const updated = objectEntry(update, 'updatedFields');
  const removed = objectEntry(update, 'removedFields');
  const truncated = objectEntry(update, 'truncatedArrays');
  const shortened = truncated?.kind === 'array' ? truncated.items.flatMap(shortenedArray) : [];
  return {
    set: mongoObject([...(updated?.kind === 'object' ? updated.entries : []), ...shortened]),
    removed:
      removed?.kind === 'array'
        ? removed.items.flatMap(item => (item.kind === 'string' ? [item.value] : []))
        : []
  };
}

/** An array that lost its last items is told by its new length alone. */
function shortenedArray(item: MongoObject['entries'][number][1]): MongoEntry[] {
  if (item.kind !== 'object') return [];
  const field = objectEntry(item, 'field');
  const newSize = objectEntry(item, 'newSize');
  return field?.kind === 'string' && newSize ? [[`${field.value}.length`, newSize]] : [];
}

const CELL_LENGTH = 200;

export interface ChangeCells {
  readonly key: string;
  /** What an update set and removed, or the new name. */
  readonly changed: string;
  readonly document: string;
}

/** Each batch of changes draws all of them again, and their documents do not change. */
const cellsOf = new WeakMap<MongoChange, ChangeCells>();

export function changeCells(change: MongoChange): ChangeCells {
  const known = cellsOf.get(change);
  if (known) return known;
  const { documentEjson } = change;
  const cells = {
    key: changeKey(change),
    changed: changedText(change),
    document: documentEjson ? previewText(readEjsonObject(documentEjson), CELL_LENGTH) : ''
  };
  cellsOf.set(change, cells);
  return cells;
}

function changedText(change: MongoChange): string {
  if (change.renamedTo !== undefined) return `now named ${change.renamedTo}`;
  const update = updateOf(change);
  if (!update) return '';
  const parts = [
    ...(update.set.entries.length > 0 ? [previewText(update.set, CELL_LENGTH)] : []),
    ...update.removed.map(name => `${name} removed`)
  ];
  return clipText(parts.join(', '), CELL_LENGTH);
}

function changeKey({ keyEjson }: MongoChange): string {
  if (keyEjson === undefined) return '';
  const key = readEjsonObject(keyEjson);
  const id = objectEntry(key, '_id');
  return previewText(key.entries.length === 1 && id ? id : key);
}

const TOO_LARGE: Readonly<Record<MongoChangePart, string>> = {
  update: 'The changed fields are too large to show',
  document: 'The document is too large to show',
  before: 'The document before the change is too large to show'
};

function changedFields(before: MongoObject, after: MongoObject): ChangedField[] {
  const names = new Set([...after.entries, ...before.entries].map(([name]) => name));
  return [...names].map(name => {
    const [was, is] = [objectEntry(before, name), objectEntry(after, name)];
    return { name, before: was, after: is, isChanged: !sameMongoValue(was, is) };
  });
}

/** All that the server sent about a change. */
export function detailRows({ id, change }: ChangeEntry, isOpen: IsOpen): DetailRow[] {
  const at = `change-${id}`;
  const update = updateOf(change);
  const before = change.beforeEjson ? readEjsonObject(change.beforeEjson) : undefined;
  const after = change.documentEjson ? readEjsonObject(change.documentEjson) : undefined;
  const title = (name: string, text: string): DetailRow => ({
    kind: 'title',
    id: `${at}-${name}`,
    text
  });
  const section = (name: string, text: string, object: MongoObject | undefined): DetailRow[] =>
    object
      ? [
          title(name, text),
          ...documentLines(object, 'shell', `${at}-${name}-line`, isOpen).map(
            (line): DetailRow => ({ kind: 'line', id: line.id, line })
          )
        ]
      : [];
  const documents =
    before && after
      ? [
          title('both', 'Before, and after as it was read after the change'),
          ...changedFields(before, after).map((field): DetailRow => ({
            kind: 'field',
            id: `${at}-field-${field.name}`,
            ...field
          }))
        ]
      : [
          ...section('before', 'Before', before),
          ...section(
            'document',
            update ? 'Document, as it was read after the change' : 'Document',
            after
          )
        ];
  const rows = [
    ...section('set', 'Changed fields', update?.set.entries.length ? update.set : undefined),
    // Next to the changed fields: under two long documents nobody would find it.
    ...(update?.removed.length
      ? [title('removed', `Removed fields: ${update.removed.join(', ')}`)]
      : []),
    ...documents,
    ...(change.tooLarge ?? []).map(part => title(`large-${part}`, TOO_LARGE[part]))
  ];
  return rows.length > 0 ? rows : [title('none', 'The server sent nothing more about it')];
}
