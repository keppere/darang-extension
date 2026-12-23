import type { HostDocumentTab } from '@host/renderer/cloudDocuments';

export interface NotebookTabPayload {
  readonly docId?: string;
  readonly filePath?: string;
}

export function isNotebookHostTab(tab: Pick<HostDocumentTab, 'extension'> | undefined): tab is Pick<
  HostDocumentTab,
  'extension'
> & {
  extension: { kind: 'notebook'; payload: NotebookTabPayload };
} {
  return tab?.extension?.kind === 'notebook';
}

export function notebookTabDocId(
  tab: Pick<HostDocumentTab, 'cloudDocumentId' | 'extension'> | undefined
): string | undefined {
  if (!tab) return undefined;
  if (tab.extension?.kind === 'notebook') {
    const payloadDocId = (tab.extension.payload as NotebookTabPayload).docId;
    if (payloadDocId) return payloadDocId;
  }
  return tab.cloudDocumentId || undefined;
}

export function notebookTabFilePath(
  tab: Pick<HostDocumentTab, 'filePath' | 'extension'> | undefined
): string | undefined {
  if (!tab) return undefined;
  if (tab.extension?.kind === 'notebook') {
    const payloadFilePath = (tab.extension.payload as NotebookTabPayload).filePath;
    if (payloadFilePath) return payloadFilePath;
  }
  return tab.filePath || undefined;
}
