import { create } from 'zustand';
import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { errorMessage } from '@shared/utils/errors';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import type { ExportCheck } from '@ext/http/shared/transfer/import.types';
import { getOpenCollection, hasUnsavedEdits } from '../collections/collections.store';
import { httpApi } from '../http.api';

/** A collection on its way to a file: what would be lost or given away, until the user says where to save it. */
export interface ExportSession {
  /** The same collection can be exported again before the answer to the first time is there. */
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly check?: ExportCheck;
  readonly isSaving?: boolean;
  readonly error?: string;
}

export const useExportStore = create<{ session?: ExportSession }>(() => ({}));

/** The text as it is on screen. Unless something is unsaved, it is there already. */
export function collectionTextOf(
  collectionId: string
): Pick<ExportSession, 'name' | 'content'> | undefined {
  const open = getOpenCollection(collectionId);
  if (open) {
    const isStored = !hasUnsavedEdits(open) && open.baseText !== '';
    return {
      name: open.name,
      content: isStored ? open.baseText : serializeCollection(open.collection)
    };
  }
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  if (!document) return undefined;
  // An empty text is a collection nothing was saved to yet.
  const content = document.content || serializeCollection(emptyCollection());
  return { name: document.name, content };
}

/** Changes the export `from` is an earlier state of, or nothing when that was closed. */
function patch(from: ExportSession, change: Partial<ExportSession>): void {
  const { session } = useExportStore.getState();
  if (session?.id !== from.id) return;
  useExportStore.setState({ session: { ...session, ...change } });
}

export async function openExport(collectionId: string): Promise<void> {
  const text = collectionTextOf(collectionId);
  if (!text || useExportStore.getState().session?.isSaving) return;
  const session: ExportSession = { id: crypto.randomUUID(), ...text };
  useExportStore.setState({ session });
  try {
    patch(session, { check: await httpApi.checkExport(session.content) });
  } catch (err) {
    patch(session, { error: errorMessage(err) });
  }
}

export function closeExport(): void {
  if (!useExportStore.getState().session?.isSaving) useExportStore.setState({ session: undefined });
}

export async function saveExport(): Promise<void> {
  const { session } = useExportStore.getState();
  if (!session?.check || session.isSaving) return;
  patch(session, { isSaving: true, error: undefined });
  try {
    const isSaved = await httpApi.saveExport(session.content, session.name);
    patch(session, { isSaving: false });
    if (isSaved) closeExport();
  } catch (err) {
    patch(session, { isSaving: false, error: `The file was not saved. ${errorMessage(err)}` });
  }
}
