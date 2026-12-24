// ──────────────────────────────────────────────
// csvFields.ts: the fields a CSV export can offer, found in a few documents, as the dotted paths `fieldAt` reads.
// ──────────────────────────────────────────────

import type { MongoObject } from '../mongoValue';

const MAX_OFFERED_FIELDS = 1_000;

export interface OfferedField {
  readonly path: string;
  /** Whether it is a column unless the user says otherwise: a document inside is left to the fields in it. */
  readonly isLeaf: boolean;
}

interface FoundField {
  isLeaf: boolean;
  readonly inner: Map<string, FoundField>;
}

function collect(document: MongoObject, into: Map<string, FoundField>): void {
  for (const [name, value] of document.entries) {
    let field = into.get(name);
    if (!field) {
      field = { isLeaf: false, inner: new Map() };
      into.set(name, field);
    }
    if (value.kind === 'object' && value.entries.length > 0) collect(value, field.inner);
    // Null says nothing about what the field holds elsewhere.
    else if (value.kind !== 'null') field.isLeaf = true;
  }
}

export function offeredFields(documents: readonly MongoObject[]): readonly OfferedField[] {
  const found = new Map<string, FoundField>();
  for (const document of documents) collect(document, found);
  const offered: OfferedField[] = [];
  const list = (fields: ReadonlyMap<string, FoundField>, prefix: string): void => {
    for (const [name, { isLeaf, inner }] of fields) {
      if (offered.length >= MAX_OFFERED_FIELDS) return;
      const path = `${prefix}${name}`;
      offered.push({ path, isLeaf: isLeaf || inner.size === 0 });
      list(inner, `${path}.`);
    }
  };
  list(found, '');
  return offered;
}
