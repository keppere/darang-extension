// ──────────────────────────────────────────────
// editScope.ts: what can be changed in a Documents tab, and why the rest cannot. The worker checks all of it again.
// ──────────────────────────────────────────────

import {
  collectionEditRefusal,
  valueAt,
  type MongoEditTarget,
  type MongoPath
} from '@ext/dialect-mongodb/shared/editPlan';
import {
  MONGO_NULL,
  mongoArray,
  mongoObject,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import {
  stepRefusal,
  type DocumentStep,
  type StagedState
} from '@ext/dialect-mongodb/shared/stagedEdits';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import type { CollectionInfoLoad } from './documentsState';

export interface EditScope {
  /** Absent until the collection's details are known. */
  readonly target?: MongoEditTarget;
  /** Why no document that is there can be changed or deleted. */
  readonly refusal?: string;
  /** Why no document can be added. */
  readonly insertRefusal?: string;
}

/** `isPartial`: the page was loaded with a projection. */
export function editScope(
  collection: string,
  load: CollectionInfoLoad,
  isPartial: boolean
): EditScope {
  if (load.kind !== 'known') {
    const refusal =
      load.kind === 'loading'
        ? 'The details of this collection are not loaded yet.'
        : 'The details of this collection could not be read, so its documents cannot be edited.';
    return { refusal, insertRefusal: refusal };
  }
  const { info } = load;
  const target: MongoEditTarget = {
    collection,
    collectionKind: info.kind,
    capped: info.isCapped,
    shardKey: info.shardKey
  };
  const kindRefusal = collectionEditRefusal(target);
  const partialRefusal = isPartial
    ? 'These documents were loaded with a projection, so they are not whole and cannot be edited. Clear the projection to edit them.'
    : undefined;
  return {
    target,
    refusal: info.editRefusal ?? kindRefusal ?? partialRefusal,
    insertRefusal:
      info.insertRefusal ??
      // A capped collection takes new documents, whatever else it refuses.
      collectionEditRefusal({ ...target, capped: false }) ??
      // Refused for no reason of the collection's own: the whole connection is read-only.
      (kindRefusal ? undefined : info.editRefusal)
  };
}

/** Why this document cannot be edited, or undefined when it can. */
export function rowRefusal(scope: EditScope, row: DocumentRow): string | undefined {
  if (row.mark === 'new') return undefined;
  if (scope.refusal) return scope.refusal;
  if (row.document.kind === 'gone') return 'This document no longer exists.';
  if (!row.subject) return 'The document has no _id, so it cannot be found again.';
  if (row.document.kind === 'stub') return 'The document is not loaded yet. Load it to edit it.';
  return row.mark === 'deleted'
    ? 'The document is marked for deletion. Undo that first.'
    : undefined;
}

/** Why this document cannot be deleted: one that is not loaded can. */
export function deleteRefusal(scope: EditScope, row: DocumentRow): string | undefined {
  if (row.document.kind === 'stub' && row.subject) return scope.refusal;
  return rowRefusal(scope, row);
}

/** Why the value at the path cannot be edited, by trying another value there. */
export function fieldRefusal(
  scope: EditScope,
  state: StagedState,
  row: DocumentRow,
  path: MongoPath
): string | undefined {
  const refusal = rowRefusal(scope, row);
  const { document, subject } = row;
  if (refusal || document.kind !== 'document' || !subject || !scope.target) return refusal;
  const step: DocumentStep =
    path.length === 0
      ? { kind: 'replace', document: otherObject(document.value) }
      : { kind: 'set', path, value: otherValue(valueAt(document.value, path)) };
  return stepRefusal(scope.target, state, subject, step);
}

function otherObject({ entries }: MongoObject): MongoObject {
  return mongoObject([...entries, ['other', MONGO_NULL]]);
}

/** Keeps what is inside, since only a change of an encrypted value is refused, not of what holds it. */
function otherValue(value: MongoValue | undefined): MongoValue {
  if (value?.kind === 'object') return otherObject(value);
  if (value?.kind === 'array') return mongoArray([...value.items, MONGO_NULL]);
  return value?.kind === 'null' ? { kind: 'undefined' } : MONGO_NULL;
}
