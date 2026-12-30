import { getHostCloudDocuments } from '@host/renderer/cloudDocuments';
import { canonicalNotebookHash, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import type { NotebookDocumentV2 } from '@ext/notebook/shared/notebookTypes';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';

export interface NotebookSaveBase {
  title: string;
  /** What the tab last loaded or saved, as text. */
  content: string;
}

function parseV2(content: string): NotebookDocumentV2 | undefined {
  try {
    const parsed = JSON.parse(content) as NotebookDocumentV2;
    return parsed?.version === 2 && parsed.doc?.type === 'doc' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version a tab's edits were made from. Sent with a save, it lets main merge them into what another window or device has
 * stored since. `undefined` when the tab has none, or the stored notebook has the old format, which cannot be merged.
 */
export function notebookSaveBase(tabId: string, documentId: string): NotebookSaveBase | undefined {
  const savedHash = useNotebookStore.getState().savedHashes[tabId];
  const stored = getHostCloudDocuments().find(d => d.id === documentId)?.content;
  const storedNotebook = stored ? parseV2(stored) : undefined;
  // The hash is the saved notebook itself, without its times.
  const saved = savedHash ? parseV2(savedHash) : undefined;
  if (!stored || !storedNotebook || !saved) return undefined;
  // Usually nobody else wrote: the stored text itself then tells main that there is nothing to merge.
  const isStored = canonicalNotebookHash(storedNotebook) === savedHash;
  return {
    title: saved.title,
    content: isStored ? stored : serializeNotebookV2({ ...storedNotebook, ...saved })
  };
}
