import type { HostDocumentTab } from '@host/renderer/cloudDocuments';

export interface DashboardTabPayload {
  docId?: string;
  filePath?: string;
  mode?: 'view' | 'edit';
}

/** Read a dashboard tab's payload if the host tab belongs to the dashboard extension. */
export function readDashboardTabPayload(
  tab: Pick<HostDocumentTab, 'extension'> | undefined
): DashboardTabPayload | undefined {
  if (tab?.extension?.kind !== 'dashboard') return undefined;
  return tab.extension.payload as DashboardTabPayload;
}

export function dashboardTabDocId(
  tab: Pick<HostDocumentTab, 'cloudDocumentId' | 'extension'> | undefined
): string | undefined {
  return readDashboardTabPayload(tab)?.docId ?? tab?.cloudDocumentId;
}

export function dashboardTabFilePath(
  tab: Pick<HostDocumentTab, 'filePath' | 'extension'> | undefined
): string | undefined {
  return readDashboardTabPayload(tab)?.filePath ?? tab?.filePath;
}

export function dashboardTabMode(
  tab: Pick<HostDocumentTab, 'extension'> | undefined
): 'view' | 'edit' {
  return readDashboardTabPayload(tab)?.mode === 'edit' ? 'edit' : 'view';
}
