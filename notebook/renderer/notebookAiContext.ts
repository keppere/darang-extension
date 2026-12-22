import { getHostCloudDocuments, getHostDocumentTab } from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { serializeNotebookMarkdown } from '@ext/notebook/renderer/notebookSchema';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import { isNotebookHostTab, notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';

/**
 * Resolves Markdown content of a notebook tab for AI context reading.
 * Prefers the live Zustand store and falls back to validated cloud JSON if the tab is not yet hydrated.
 */
export async function readNotebookAiContent(tabId: string): Promise<string | undefined> {
  const store = useNotebookStore.getState();
  if (store.loadErrors[tabId]) return undefined;

  const doc = store.notebooks[tabId];
  if (doc) {
    return serializeNotebookMarkdown(doc.doc);
  }

  const tab = getHostDocumentTab(tabId);
  if (!tab || !isNotebookHostTab(tab)) return undefined;

  const docId = notebookTabDocId(tab);
  if (!docId) return undefined;

  const cloudDoc = getHostCloudDocuments().find(d => d.id === docId);
  if (!cloudDoc || typeof cloudDoc.content !== 'string') return undefined;

  const validation = validateNotebookJson(cloudDoc.content, 'cloud', {
    documentName: cloudDoc.name,
    fallbackTitle: tab.title
  });
  if (!validation.ok) return undefined;

  return serializeNotebookMarkdown(validation.doc.doc);
}
