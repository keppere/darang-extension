// ──────────────────────────────────────────────
// stagedRows.ts: the loaded page with the staged changes on it, as every view shows it: new documents first, then the
// page's own with their changes made.
// ──────────────────────────────────────────────

import { bsonByteLength } from './bsonSize';
import type { ShownDocument } from './documentPage';
import { valueAt, type MongoEditTarget, type MongoPath } from './editPlan';
import { sameMongoValue } from './mongoEjson';
import {
  documentId,
  stagedDocument,
  stagedKind,
  type StagedDocument,
  type StagedKind,
  type StagedOrigin,
  type StagedState,
  type StageSubject
} from './stagedEdits';

export interface DocumentRow {
  /** Names the row on this page. */
  readonly id: string;
  /** Its place among the page's own documents; absent for a new one. */
  readonly at?: number;
  readonly document: ShownDocument;
  /** What a change is made to; absent when the document cannot be found again. */
  readonly subject?: StageSubject;
  readonly staged?: StagedDocument;
  readonly mark?: StagedKind;
}

/**
 * `target` is absent until the collection's details are known: without the shard key a document cannot be told apart.
 * `isPartial`: the page was loaded with a projection, so its documents are not whole and take no changes.
 */
export function documentRows(
  documents: readonly ShownDocument[],
  state: StagedState,
  target: MongoEditTarget | undefined,
  isPartial: boolean
): DocumentRow[] {
  const added = state.documents.filter(({ origin }) => origin.kind === 'new').map(newRow);
  const shown = documents.map((document, at): DocumentRow => {
    const row = { id: String(at), at, document };
    const origin = isPartial ? undefined : originOf(document);
    const id = origin && target && documentId(target, originFields(origin));
    if (!origin || id === undefined) return row;
    const staged = stagedDocument(state, id);
    if (!staged) return { ...row, subject: { id, origin } };
    return {
      ...row,
      document: withChanges(document, staged),
      subject: staged,
      staged,
      mark: stagedKind(staged)
    };
  });
  return [...added, ...shown];
}

/** Whether a save would change the value at the path. All of a new document counts as changed. */
export function isChangedAt({ staged }: DocumentRow, path: MongoPath): boolean {
  if (!staged || staged.deletedAt !== undefined || staged.origin.kind === 'stub') return false;
  if (staged.origin.kind === 'new') return true;
  return !sameMongoValue(valueAt(staged.origin.document, path), valueAt(staged.current, path));
}

function newRow(staged: StagedDocument): DocumentRow {
  const { id, current } = staged;
  const document = {
    kind: 'document' as const,
    value: current,
    byteLength: bsonByteLength(current)
  };
  return { id, document, subject: staged, staged, mark: 'new' };
}

function originOf(
  document: ShownDocument
): Exclude<StagedOrigin, { readonly kind: 'new' }> | undefined {
  switch (document.kind) {
    case 'document':
      return { kind: 'loaded', document: document.value };
    case 'stub':
      return { kind: 'stub', key: document.key };
    case 'gone':
      return undefined;
    default:
      return document satisfies never;
  }
}

function originFields(origin: Exclude<StagedOrigin, { readonly kind: 'new' }>) {
  return origin.kind === 'loaded' ? origin.document : origin.key;
}

function withChanges(document: ShownDocument, { origin, current }: StagedDocument): ShownDocument {
  return document.kind === 'document' && origin.kind === 'loaded'
    ? { ...document, value: current }
    : document;
}
