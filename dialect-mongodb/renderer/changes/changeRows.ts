// ──────────────────────────────────────────────
// changeRows.ts: the list of changes as rows: one for each change, and under an open one what changed, the document and
// how it was before.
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
  type MongoObject
} from '@ext/dialect-mongodb/shared/mongoValue';
import { clipText, previewText } from '@ext/dialect-mongodb/shared/valueText';
import type { ChangeEntry } from './changesState';

export type ChangeRow =
  | { readonly kind: 'change'; readonly id: string; readonly entry: ChangeEntry; isOpen: boolean }
  | { readonly kind: 'title'; readonly id: string; readonly text: string }
  | { readonly kind: 'line'; readonly id: string; readonly line: DocumentLine };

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

const SUMMARY_LENGTH = 200;

/** What a change did, on one line. */
export function changeSummary(change: MongoChange): string {
  const { documentEjson, renamedTo } = change;
  if (renamedTo !== undefined) return `now named ${renamedTo}`;
  const update = updateOf(change);
  if (update) {
    const names = [
      ...update.set.entries.map(([name]) => name),
      ...update.removed.map(name => `${name} removed`)
    ];
    return clipText(names.join(', '), SUMMARY_LENGTH);
  }
  return documentEjson === undefined
    ? ''
    : previewText(readEjsonObject(documentEjson), SUMMARY_LENGTH);
}

export function changeKey({ keyEjson }: MongoChange): string {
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

function detailRows({ id, change }: ChangeEntry, isOpen: IsOpen): ChangeRow[] {
  const at = `change-${id}`;
  const update = updateOf(change);
  const sections: [name: string, title: string, object: MongoObject | undefined][] = [
    ['set', 'Changed fields', update?.set.entries.length ? update.set : undefined],
    ['before', 'Before', change.beforeEjson ? readEjsonObject(change.beforeEjson) : undefined],
    [
      'document',
      update ? 'Document, as it was read after the change' : 'Document',
      change.documentEjson ? readEjsonObject(change.documentEjson) : undefined
    ]
  ];
  const title = (name: string, text: string): ChangeRow => ({
    kind: 'title',
    id: `${at}-${name}`,
    text
  });
  // Next to the changed fields: under two long documents nobody would find it.
  const removed = update?.removed.length
    ? [title('removed', `Removed fields: ${update.removed.join(', ')}`)]
    : [];
  const rows = sections.flatMap(([name, text, object]): ChangeRow[] => [
    ...(object
      ? [
          title(name, text),
          ...documentLines(object, 'shell', `${at}-${name}-line`, isOpen).map(
            (line): ChangeRow => ({ kind: 'line', id: line.id, line })
          )
        ]
      : []),
    ...(name === 'set' ? removed : [])
  ]);
  for (const part of change.tooLarge ?? []) rows.push(title(`large-${part}`, TOO_LARGE[part]));
  return rows.length > 0 ? rows : [title('none', 'The server sent nothing more about it')];
}

export function changeRows(
  entries: readonly ChangeEntry[],
  openEntries: ReadonlySet<number>,
  isOpen: IsOpen
): ChangeRow[] {
  return entries.flatMap(entry => {
    const isEntryOpen = openEntries.has(entry.id);
    const row = { kind: 'change', id: `change-${entry.id}`, entry, isOpen: isEntryOpen } as const;
    return isEntryOpen ? [row, ...detailRows(entry, isOpen)] : [row];
  });
}
