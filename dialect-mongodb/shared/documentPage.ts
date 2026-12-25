// ──────────────────────────────────────────────
// documentPage.ts: the documents of one loaded page as the Documents tab holds them, and the same page as a table.
// ──────────────────────────────────────────────

import { readEjsonObject } from './mongoEjson';
import type { MongoObject, MongoValue } from './mongoValue';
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
  readonly name: string;
  /** `mixed` when the documents hold different types, `null` left aside. */
  readonly type: string;
}

export interface DocumentTable {
  readonly columns: readonly DocumentColumn[];
  /** One per document, by field name; a missing field is an empty text. */
  readonly rows: Record<string, unknown>[];
}

const MIXED = 'mixed';

/** A column per top-level field, in the order they first appear, `_id` first. */
export function documentTable(documents: readonly ShownDocument[]): DocumentTable {
  const types = new Map<string, string>();
  const cells = documents.map(document => {
    const row = new Map<string, MongoValue>();
    for (const [name, value] of knownFields(document).entries) {
      if (row.has(name)) continue;
      row.set(name, value);
      types.set(name, commonType(types.get(name), typeLabel(value)));
    }
    return row;
  });
  const names = [...types.keys()].sort((a, b) => Number(b === '_id') - Number(a === '_id'));
  // Where the column does not say the type, the cell does: `10`, `"10"`, `NumberLong("10")`.
  const textOf = (name: string, value: MongoValue) =>
    types.get(name) === MIXED && value.kind !== 'null' ? previewText(value) : cellText(value);
  return {
    columns: names.map(name => ({ name, type: types.get(name) ?? '' })),
    rows: cells.map(row => {
      // No prototype: a field may be named `__proto__` or `constructor`.
      const byName = Object.create(null) as Record<string, unknown>;
      for (const name of names) {
        const value = row.get(name);
        byName[name] = value ? textOf(name, value) : '';
      }
      return byName;
    })
  };
}

function commonType(seen: string | undefined, type: string): string {
  if (seen === undefined || seen === 'null') return type;
  return type === 'null' || type === seen ? seen : MIXED;
}
