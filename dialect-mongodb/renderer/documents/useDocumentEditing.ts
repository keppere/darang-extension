// ──────────────────────────────────────────────
// useDocumentEditing.ts: what the views, the menu and the dialogs of a Documents tab use to change documents. A change
// that is not possible is refused when it is tried, and the tab says why.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { MenuItem } from '@host/renderer/ui';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { valueAt, type MongoPath } from '@ext/dialect-mongodb/shared/editPlan';
import { cellDraft, readCell } from '@ext/dialect-mongodb/shared/cellEdit';
import { sameMongoValue } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  MONGO_NULL,
  mongoObject,
  withoutEntry,
  type MongoObject,
  type MongoValueKind
} from '@ext/dialect-mongodb/shared/mongoValue';
import { newObjectId } from '@ext/dialect-mongodb/shared/newObjectId';
import {
  stagedDocument,
  stepRefusal,
  type DocumentStep,
  type StagedAction,
  type StagedDocument,
  type StagedState,
  type StageSubject
} from '@ext/dialect-mongodb/shared/stagedEdits';
import { documentRows, type DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { allOrNothingRefusal } from '@ext/dialect-mongodb/shared/stagedSave';
import { errorMessage } from '@shared/utils/errors';
import { deleteRefusal, editScope, fieldRefusal, rowRefusal, type EditScope } from './editScope';
import type { MongoDocumentsTabPayload } from './mongoDocumentsTabKind';
import { checkUnknownWrite, saveStaged, type SavedDocuments, type SavePlace } from './saveStaged';
import {
  dispatchStaged,
  setTypedText,
  stagedEdits,
  typedText,
  useStagedEdits
} from './stagedEdits.store';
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

export type EditDialogState =
  | FieldDialogState
  | { readonly kind: 'review' }
  | { readonly kind: 'compare'; readonly id: string };

export interface EditMenuState {
  readonly x: number;
  readonly y: number;
  /** All that are selected; the first is the one the menu was opened on. */
  readonly rows: readonly [DocumentRow, ...DocumentRow[]];
  /** The value the menu was opened on; empty or absent for the document itself. */
  readonly path?: MongoPath;
  /** What else can be done where it was opened. */
  readonly moreItems?: readonly MenuItem[];
}

export type DrawerView = 'fields' | 'text';

/** The document whose details are open beside the others. */
export interface OpenDocument {
  /** `rowKey` of its row. */
  readonly key: string;
  readonly view: DrawerView;
}

/** A value as it is edited where it stands. */
export interface OpenValue {
  readonly text: string;
  readonly typeName: string;
  readonly isShellText: boolean;
  readonly choices?: readonly string[];
  readonly isReadOnly?: boolean;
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
  readonly open?: OpenDocument;
  /** Asks first where text that was typed and not applied would be lost. */
  readonly setOpen: (open: OpenDocument | undefined) => Promise<void>;
  /** The text a value is edited as. Undefined where nothing can be edited: the tab then says why. */
  readonly openValue: (
    row: DocumentRow,
    path: MongoPath,
    columnKind?: MongoValueKind
  ) => OpenValue | undefined;
  /** Stages what was typed over a value, or gives the reason why it cannot be. */
  readonly commitValue: (
    row: DocumentRow,
    path: MongoPath,
    text: string,
    columnKind?: MongoValueKind
  ) => string | undefined;
  /** Stages the whole document as it was written, or gives the reason why it cannot be. */
  readonly commitDocument: (row: DocumentRow, document: MongoObject) => string | undefined;
  readonly setNull: (row: DocumentRow, path: MongoPath) => void;
  /** A value and its type, in a dialog. */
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
  const [open, setOpenDocument] = useState<OpenDocument>();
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

  const setOpen = async (next: OpenDocument | undefined) => {
    const isItsOwn = next !== undefined && next.key === typedText(tabId)?.key;
    // The tab was put away in between: the text is what the document was left with.
    if (isItsOwn && !open) setOpenDocument({ ...next, view: 'text' });
    else if ((isItsOwn && next.view === 'text') || (await mayLeaveText(tabId)))
      setOpenDocument(next);
  };
  const editDocument = (row: DocumentRow) =>
    attemptOn(row, [], () => void setOpen({ key: rowKey(row), view: 'text' }));
  /** Stages the step unless it is refused, and then says why without a line above the documents. */
  const tryStep = (row: DocumentRow, step: DocumentStep): string | undefined => {
    const { subject } = row;
    const { target } = scope;
    if (!subject || !target) return rowRefusal(scope, row) ?? 'This document cannot be edited.';
    const current = stagedEdits(tabId);
    if (current.isSaving) return 'Your changes are being saved. Try again in a moment.';
    return (
      stepRefusal(target, current, subject, step) ??
      stage({ type: 'change', target, subject, step })
    );
  };
  /** The new row, unless it was refused. */
  const add = (document: MongoObject): StagedDocument | undefined =>
    stage({ type: 'add', document }) ? undefined : stagedEdits(tabId).documents.at(-1);
  const addDocument = async () => {
    if (!(await mayLeaveText(tabId))) return;
    const added = add(mongoObject([['_id', newObjectId()]]));
    if (added) setOpenDocument({ key: added.id, view: 'text' });
  };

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
    open,
    setOpen,
    openValue: (row, path, columnKind) => {
      const { document } = row;
      if (staged.isSaving || document.kind !== 'document') return undefined;
      const value = valueAt(document.value, path);
      const { kind: _kind, ...draft } = cellDraft(value, columnKind);
      const refusal = fieldRefusal(scope, staged, row, path);
      if (!refusal) return draft;
      // What a line above the documents says already is not said twice.
      if (info.kind !== 'known' || refusal !== info.info.editRefusal)
        stage({ type: 'refuse', reason: refusal });
      return value && value.kind !== 'null' ? { ...draft, isReadOnly: true } : undefined;
    },
    commitValue: (row, path, text, columnKind) => {
      const { document } = row;
      if (document.kind !== 'document') return 'The document is not loaded.';
      const old = valueAt(document.value, path);
      const read = readCell(old, columnKind, text);
      if (!read.ok) return read.message;
      if (sameMongoValue(old, read.value)) return undefined;
      return tryStep(row, { kind: 'set', path, value: read.value });
    },
    commitDocument: (row, document) => {
      if (row.document.kind === 'document' && sameMongoValue(row.document.value, document))
        return undefined;
      return tryStep(row, { kind: 'replace', document });
    },
    setNull: (row, path) =>
      attemptOn(row, path, ({ subject }) => {
        const { target } = scope;
        const step = { kind: 'set', path, value: MONGO_NULL } as const;
        if (target) stage({ type: 'change', target, subject, step });
      }),
    addDocument: () => attempt(scope.insertRefusal, () => void addDocument()),
    duplicateDocument: row => {
      const { document } = row;
      const partRefusal = document.kind === 'document' ? undefined : rowRefusal(scope, row);
      attempt(scope.insertRefusal ?? partialCopyRefusal(isPartial, row) ?? partRefusal, () => {
        if (document.kind !== 'document') return;
        const { entries } = withoutEntry(document.value, '_id');
        add(mongoObject([['_id', newObjectId()], ...entries]));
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
      if (!(await mayLeaveText(tabId))) return;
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

/** True once there is no text left that was typed in the drawer and not applied. */
async function mayLeaveText(tabId: string): Promise<boolean> {
  if (!typedText(tabId)) return true;
  const isSure = await hostDialogs.confirm({
    title: 'Discard Your Text?',
    message: 'What you typed in this document has not been applied.',
    confirmText: 'Discard',
    cancelText: 'Keep Editing',
    isDangerous: true
  });
  if (isSure) setTypedText(tabId, undefined);
  return isSure;
}

function partialCopyRefusal(isPartial: boolean, { mark }: DocumentRow): string | undefined {
  return isPartial && mark !== 'new'
    ? 'This document was loaded with a projection, so a copy would not be whole. Clear the projection to duplicate it.'
    : undefined;
}

/** The document's own id where it has one, so that a selection and the open drawer stay with their document. */
export function rowKey(row: DocumentRow): string {
  return row.subject?.id ?? row.id;
}
