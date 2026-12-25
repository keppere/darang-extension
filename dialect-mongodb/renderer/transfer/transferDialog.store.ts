// ──────────────────────────────────────────────
// transferDialog.store.ts: the import or export dialog that is open, if any. Menus and the Documents tab open it; the
// pack's app effect draws it.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import type { DocumentsQuery } from '../documents/documentsState';

export interface ExportSubject {
  readonly connectionId: string;
  readonly database: string;
  readonly collection: string;
  /** The query of the Documents tab it was opened from. */
  readonly query?: DocumentsQuery;
}

export interface ImportSubject {
  readonly connectionId: string;
  readonly database: string;
  /** Absent when it was opened from a database: the import then makes a new collection. */
  readonly collection?: string;
  /** Called when documents may have been written into `collection`. */
  readonly onWritten?: () => void;
}

export type TransferDialog =
  | { readonly kind: 'export'; readonly subject: ExportSubject }
  | { readonly kind: 'import'; readonly subject: ImportSubject };

interface TransferDialogStore {
  readonly dialog?: TransferDialog;
  readonly close: () => void;
}

export const useTransferDialog = create<TransferDialogStore>(set => ({
  close: () => set({ dialog: undefined })
}));

/** A dialog that is open stays, since a job may be running in it. */
function open(dialog: TransferDialog): void {
  if (!useTransferDialog.getState().dialog) useTransferDialog.setState({ dialog });
}

export const openExportDialog = (subject: ExportSubject): void => open({ kind: 'export', subject });
export const openImportDialog = (subject: ImportSubject): void => open({ kind: 'import', subject });
