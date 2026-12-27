// ──────────────────────────────────────────────
// documentPage.ts: the documents of one loaded page as the Documents tab holds them, and the same page as a table.
// ──────────────────────────────────────────────

import { readEjsonObject } from './mongoEjson';
import type { MongoObject, MongoValue, MongoValueKind } from './mongoValue';
import type { MongoPageDocument } from './ops';
import { cellText, previewText, typeLabel } from './valueText';

export type ShownDocument =
  | { readonly kind: 'document'; readonly value: MongoObject; readonly byteLength: number }
  /** Too large to come with its page. `error` is why loading it on its own failed. */
  | {
      readonly kind: 'stub';
      readonly key: MongoObject;
      readonly keyEjson: string;
      readonly byteLength: number;
      readonly error?: string;
    }
  /** A stub that was deleted before it was loaded. */
  | { readonly kind: 'gone'; readonly key: MongoObject };

export function shownDocument(document: MongoPageDocument): ShownDocument {
  const { byteLength } = document;
  if (document.kind === 'document') {
    return { kind: 'document', value: readEjsonObject(document.documentEjson), byteLength };
  }
  const { keyEjson } = document;
  return { kind: 'stub', key: readEjsonObject(keyEjson), keyEjson, byteLength };
}

/** What is known of a document: all of it, or only its `_id` and shard key. */
export function knownFields(document: ShownDocument): MongoObject {
  return document.kind === 'document' ? document.value : document.key;
}

export interface DocumentColumn {
  /** Unique in the table: the names down to the field, joined with dots. */
  readonly name: string;
  readonly path: readonly string[];
  /** `mixed` when the documents hold different types, `null` left aside. */
  readonly type: string;
  /** The type most of its values have, for a value that is not there yet. Absent when all of them are missing or null. */
  readonly kind?: MongoValueKind;
}

export interface DocumentTable {
  readonly columns: readonly DocumentColumn[];
  /** One per document, by column name; a missing field is an empty text. */
  readonly rows: Record<string, unknown>[];
}

const MIXED = 'mixed';

/** Names a column in the list of those shown by their fields. */
export function columnKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

interface ColumnDraft {
  readonly path: readonly string[];
  type?: string;
  readonly kinds: Map<MongoValueKind, number>;
}

/**
 * A column per top-level field, in the order they first appear, `_id` first. An object whose `columnKey` is in `expanded` gets
 * a column per field of its own instead; where it is something else in a document, its own column stays beside them.
 */
export function documentTable(
  documents: readonly ShownDocument[],
  expanded: ReadonlySet<string> = NOTHING_EXPANDED
): DocumentTable {
  const drafts = new Map<string, ColumnDraft>();
  const cells = documents.map(document => {
    const row = new Map<string, MongoValue>();
    const addFields = (object: MongoObject, parent: readonly string[]) => {
      for (const [name, value] of object.entries) {
        const path = [...parent, name];
        const key = columnKey(path);
        if (row.has(key)) continue;
        const isExpanded = expanded.has(key);
        if (isExpanded && value.kind === 'object' && value.entries.length > 0) {
          addFields(value, path);
          continue;
        }
        if (isExpanded && value.kind === 'null') continue;
        row.set(key, value);
        noteValue(drafts, key, path, value);
      }
    };
    addFields(knownFields(document), []);
    return row;
  });
  const keys = [...drafts.keys()].sort((a, b) => Number(b === ID_KEY) - Number(a === ID_KEY));
  const names = new Set<string>();
  const columns = keys.map((key): DocumentColumn => {
    const { path, type = '', kinds } = drafts.get(key) ?? { path: [], kinds: new Map() };
    let name = path.join('.');
    // A field may have a dot in its own name.
    while (names.has(name)) name += ' ';
    names.add(name);
    return { name, path, type, kind: mostFrequent(kinds) };
  });
  // Where the column does not say the type, the cell does: `10`, `"10"`, `NumberLong("10")`.
  const textOf = (type: string, value: MongoValue) =>
    type === MIXED && value.kind !== 'null' ? previewText(value) : cellText(value);
  return {
    columns,
    rows: cells.map(row => {
      // No prototype: a field may be named `__proto__` or `constructor`.
      const byName = Object.create(null) as Record<string, unknown>;
      columns.forEach(({ name, type }, at) => {
        const value = row.get(keys[at]);
        byName[name] = value ? textOf(type, value) : '';
      });
      return byName;
    })
  };
}

const NOTHING_EXPANDED: ReadonlySet<string> = new Set();
const ID_KEY = columnKey(['_id']);

function noteValue(
  drafts: Map<string, ColumnDraft>,
  key: string,
  path: readonly string[],
  value: MongoValue
): void {
  const draft = drafts.get(key) ?? { path, kinds: new Map<MongoValueKind, number>() };
  drafts.set(key, draft);
  draft.type = commonType(draft.type, typeLabel(value));
  if (value.kind !== 'null') draft.kinds.set(value.kind, (draft.kinds.get(value.kind) ?? 0) + 1);
}

function mostFrequent(kinds: ReadonlyMap<MongoValueKind, number>): MongoValueKind | undefined {
  return [...kinds].sort(([, a], [, b]) => b - a)[0]?.[0];
}

function commonType(seen: string | undefined, type: string): string {
  if (seen === undefined || seen === 'null') return type;
  return type === 'null' || type === seen ? seen : MIXED;
}
