// ──────────────────────────────────────────────
// useDocumentEditing.ts: what the views, the menu and the dialogs of a Documents tab use to change documents. A change
// that is not possible is refused when it is tried, and the tab says why.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { valueAt, type MongoPath } from '@ext/dialect-mongodb/shared/editPlan';
import {
  mongoObject,
  withoutEntry,
  type MongoObject
} from '@ext/dialect-mongodb/shared/mongoValue';
import { newObjectId } from '@ext/dialect-mongodb/shared/newObjectId';
import {
  stagedDocument,
  type StagedAction,
  type StagedState,
  type StageSubject
} from '@ext/dialect-mongodb/shared/stagedEdits';
import { documentRows, type DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { allOrNothingRefusal } from '@ext/dialect-mongodb/shared/stagedSave';
import { errorMessage } from '@shared/utils/errors';
import { deleteRefusal, editScope, fieldRefusal, rowRefusal, type EditScope } from './editScope';
import type { MongoDocumentsTabPayload } from './mongoDocumentsTabKind';
import { checkUnknownWrite, saveStaged, type SavedDocuments, type SavePlace } from './saveStaged';
import { dispatchStaged, stagedEdits, useStagedEdits } from './stagedEdits.store';
import type { MongoDocuments } from './useMongoDocuments';

/** The document a dialog works on, as it was when the dialog opened. */
interface DialogDocument {
  readonly subject: StageSubject;
  readonly document: MongoObject;
}

export type FieldDialogState = DialogDocument &
  (
    | { readonly kind: 'editField' | 'renameField'; readonly path: MongoPath }
    /** `name` is set when the user chose an empty cell of that column. */
    | { readonly kind: 'addField'; readonly parentPath: MongoPath; readonly name?: string }
  );

export type DocumentDialogState =
  | (DialogDocument & { readonly kind: 'editDocument' })
  | { readonly kind: 'addDocument'; readonly document: MongoObject; readonly isCopy: boolean };

export type EditDialogState =
  | FieldDialogState
  | DocumentDialogState
  | { readonly kind: 'review' }
  | { readonly kind: 'compare'; readonly id: string };

export interface EditMenuState {
  readonly x: number;
  readonly y: number;
  /** All that are selected; the first is the one the menu was opened on. */
  readonly rows: readonly [DocumentRow, ...DocumentRow[]];
  /** The value the menu was opened on; empty or absent for the document itself. */
  readonly path?: MongoPath;
}

export interface DocumentEditing {
  readonly tabId: string;
  readonly scope: EditScope;
  readonly staged: StagedState;
  /** The page as every view shows it: new documents first, then its own with their changes made. */
  readonly rows: readonly DocumentRow[];
  readonly dialog?: EditDialogState;
  readonly menu?: EditMenuState;
  readonly isConnected: boolean;
  readonly wantsTransaction: boolean;
  /** Why "All or nothing" cannot be used for what is staged. */
  readonly transactionRefusal?: string;
  readonly setWantsTransaction: (isWanted: boolean) => void;
  readonly showDialog: (dialog: EditDialogState | undefined) => void;
  readonly showMenu: (menu: EditMenuState | undefined) => void;
  /** Gives the reason when the change was refused. */
  readonly stage: (action: StagedAction) => string | undefined;
  readonly editValue: (row: DocumentRow, path: MongoPath) => void;
  readonly renameField: (row: DocumentRow, path: MongoPath) => void;
  readonly addField: (row: DocumentRow, parentPath: MongoPath) => void;
  readonly removeField: (row: DocumentRow, path: MongoPath) => void;
  readonly editDocument: (row: DocumentRow) => void;
  readonly addDocument: () => void;
  readonly duplicateDocument: (row: DocumentRow) => void;
  readonly deleteDocuments: (rows: readonly DocumentRow[]) => void;
  readonly save: () => Promise<void>;
  /** Takes what is on the server now: drops the changes, or finds out whether they were written. */
  readonly reload: (id: string) => Promise<void>;
}

const NO_DOCUMENTS: readonly ShownDocument[] = [];

export function useDocumentEditing(
  tabId: string,
  { connectionId, database, collection }: MongoDocumentsTabPayload,
  { state, dispatch, isConnected }: MongoDocuments
): DocumentEditing {
  const staged = useStagedEdits(tabId);
  const [dialog, showDialog] = useState<EditDialogState>();
  const [menu, showMenu] = useState<EditMenuState>();
  const [wantsTransaction, setWantsTransaction] = useState(false);
  const { info, page } = state;
  const isPartial = page?.query.projectionEjson !== undefined;
  const documents = page?.documents ?? NO_DOCUMENTS;
  const scope = useMemo(
    () => editScope(collection, info, isPartial),
    [collection, info, isPartial]
  );
  const rows = useMemo(
    () => documentRows(documents, staged, scope.target, isPartial),
    [documents, staged, scope.target, isPartial]
  );
  const transactionRefusal = allOrNothingRefusal(
    info.kind === 'known' && info.info.hasTransactions,
    staged.documents
  );

  const stage = (action: StagedAction) => {
    dispatchStaged(tabId, action);
    return stagedEdits(tabId).refusal;
  };
  const attempt = (refusal: string | undefined, act: () => void) => {
    if (staged.isSaving) return;
    if (refusal) {
      stage({ type: 'refuse', reason: refusal });
    } else {
      stage({ type: 'clearRefusal' });
      act();
    }
  };
  /** `path` is what will change; empty for the document itself. */
  const attemptOn = (
    row: DocumentRow,
    path: MongoPath,
    act: (dialogDocument: DialogDocument) => void
  ) =>
    attempt(fieldRefusal(scope, staged, row, path), () => {
      const { subject, document } = row;
      if (subject && document.kind === 'document') act({ subject, document: document.value });
    });

  const editDocument = (row: DocumentRow) =>
    attemptOn(row, [], of => showDialog({ kind: 'editDocument', ...of }));

  /** Shows what a save or a look at the server brought. */
  const show = async (work: (place: SavePlace) => Promise<SavedDocuments>) => {
    const { target } = scope;
    if (!target) return;
    try {
      const saved = await work({ tabId, connectionId, database, target });
      if (saved.written.size > 0) {
        dispatch({ type: 'documentsWritten', target, written: saved.written });
      }
      if (saved.needsRefresh) dispatch({ type: 'refresh' });
    } catch (err) {
      stage({ type: 'refuse', reason: errorMessage(err) });
    }
  };

  return {
    tabId,
    scope,
    staged,
    rows,
    dialog,
    menu,
    isConnected,
    wantsTransaction,
    transactionRefusal,
    setWantsTransaction,
    showDialog,
    showMenu,
    stage,
    editDocument,
    editValue: (row, path) => {
      if (path.length === 0) return editDocument(row);
      attemptOn(row, path, of => {
        const name = path.at(-1);
        if (valueAt(of.document, path)) showDialog({ kind: 'editField', path, ...of });
        else if (typeof name === 'string')
          showDialog({ kind: 'addField', parentPath: path.slice(0, -1), name, ...of });
      });
    },
    renameField: (row, path) =>
      attemptOn(row, path, of => showDialog({ kind: 'renameField', path, ...of })),
    addField: (row, parentPath) =>
      attemptOn(row, parentPath, of => showDialog({ kind: 'addField', parentPath, ...of })),
    removeField: (row, path) =>
      attemptOn(row, path, ({ subject }) => {
        const { target } = scope;
        if (target) stage({ type: 'change', target, subject, step: { kind: 'unset', path } });
      }),
    addDocument: () =>
      attempt(scope.insertRefusal, () =>
        showDialog({
          kind: 'addDocument',
          document: mongoObject([['_id', newObjectId()]]),
          isCopy: false
        })
      ),
    duplicateDocument: row => {
      const { document } = row;
      const partRefusal = document.kind === 'document' ? undefined : rowRefusal(scope, row);
      attempt(scope.insertRefusal ?? partialCopyRefusal(isPartial, row) ?? partRefusal, () => {
        if (document.kind !== 'document') return;
        const { entries } = withoutEntry(document.value, '_id');
        const copy = mongoObject([['_id', newObjectId()], ...entries]);
        showDialog({ kind: 'addDocument', document: copy, isCopy: true });
      });
    },
    deleteDocuments: toDelete => {
      const refusal = toDelete.map(row => deleteRefusal(scope, row)).find(Boolean);
      attempt(refusal, () => {
        const { target } = scope;
        const subjects = toDelete.flatMap(({ subject }) => (subject ? [subject] : []));
        // New documents can be taken away again without a target: they are only here.
        if (target) stage({ type: 'delete', target, subjects });
      });
    },
    save: async () => {
      showDialog(undefined);
      if (wantsTransaction && transactionRefusal) {
        stage({ type: 'refuse', reason: transactionRefusal });
        return;
      }
      await show(place => saveStaged(place, { allOrNothing: wantsTransaction }));
    },
    reload: async id => {
      const document = stagedDocument(staged, id);
      if (!document) return;
      showDialog(undefined);
      const { outcome } = document;
      await show(async place => {
        if (outcome?.kind === 'unknown') return checkUnknownWrite(place, document);
        stage({ type: 'discard', id });
        const isShown = outcome?.kind === 'conflict' && document.origin.kind === 'loaded';
        return {
          written: new Map(isShown ? [[id, outcome.current]] : []),
          needsRefresh: !isShown
        };
      });
    }
  };
}

function partialCopyRefusal(isPartial: boolean, { mark }: DocumentRow): string | undefined {
  return isPartial && mark !== 'new'
    ? 'This document was loaded with a projection, so a copy would not be whole. Clear the projection to duplicate it.'
    : undefined;
}
