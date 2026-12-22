import {
  serializeDashboard,
  validateDashboardJson
} from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { dashboardTabDocId, dashboardTabFilePath } from '@ext/dashboard/renderer/dashboardTabRef';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('dashboard-persistence');

export async function saveDashboardTab(tabId: string, saveAs = false): Promise<void> {
  const [
    {
      createCloudDocumentInStore,
      getHostDocumentTab,
      loadCloudDocuments,
      renameHostTab,
      setHostTabCloudDocumentId,
      setHostTabSaved,
      updateCloudDocumentRecord,
      updateHostTabConnectionAndDatabase
    },
    { getHostActiveConnection },
    { promptHostDialog }
  ] = await Promise.all([
    import('@host/renderer/cloudDocuments'),
    import('@host/renderer/query'),
    import('@host/renderer/uiState')
  ]);

  const tab = getHostDocumentTab(tabId);
  if (!tab) return;

  const doc = useDashboardStore.getState().getDocument(tab.id);
  if (!doc) {
    log.warn('Cannot save dashboard: no document found', { tabId: tab.id });
    return;
  }

  const cloudDocId = dashboardTabDocId(tab);
  if (cloudDocId && !saveAs) {
    const content = serializeDashboard(doc);
    try {
      await updateCloudDocumentRecord({
        id: cloudDocId,
        name: tab.title,
        content,
        connectionId: doc.metadata?.defaultConnectionId || tab.connectionId || undefined,
        database: doc.metadata?.defaultDatabase || tab.database || undefined
      });
      setHostTabSaved(tab.id);
      useDashboardStore.getState().markSaved(tab.id);
      void loadCloudDocuments();
    } catch (err) {
      log.error('Failed to save dashboard', err);
    }
    return;
  }

  const name = await promptHostDialog({
    title: saveAs ? 'Save Dashboard As' : 'Save Dashboard',
    message: 'Enter a name for this dashboard:',
    promptDefaultValue: tab.title,
    confirmText: 'Save',
    cancelText: 'Cancel'
  });
  if (!name) return;

  const content = serializeDashboard(doc);
  const { connectionId: activeConnectionId, database: activeDatabase } = getHostActiveConnection();
  const targetConnId =
    doc.metadata?.defaultConnectionId || tab.connectionId || activeConnectionId || undefined;
  const targetDb = doc.metadata?.defaultDatabase || tab.database || activeDatabase || undefined;

  const newDoc = await createCloudDocumentInStore(
    name,
    'dashboard',
    content,
    targetConnId,
    targetDb
  );
  if (newDoc) {
    setHostTabCloudDocumentId(tab.id, newDoc.id);
    renameHostTab(tab.id, newDoc.name);
    setHostTabSaved(tab.id);
    useDashboardStore.getState().markSaved(tab.id);

    if (targetConnId) {
      updateHostTabConnectionAndDatabase(tab.id, targetConnId, targetDb || '');
    }

    await loadCloudDocuments();
  }
}

export async function discardDashboardFromSaved(
  tabId: string,
  content: string | null,
  source: 'file' | 'cloud' | 'unbound',
  context?: { defaultConnectionId?: string; defaultDatabase?: string }
): Promise<void> {
  const [{ getHostDocumentTab }, { alertHostDialog }] = await Promise.all([
    import('@host/renderer/cloudDocuments'),
    import('@host/renderer/uiState')
  ]);
  const tab = getHostDocumentTab(tabId);
  const filePath = dashboardTabFilePath(tab);
  const effectiveSource =
    source === 'unbound'
      ? filePath
        ? 'file'
        : dashboardTabDocId(tab)
          ? 'cloud'
          : 'unbound'
      : source;
  const store = useDashboardStore.getState();

  const warnDiscardFailed = async (reason: string, isBroken: boolean) => {
    const target = effectiveSource === 'file' ? 'file' : 'cloud document';
    const sentence = reason.endsWith('.') ? reason : `${reason}.`;
    const details = isBroken
      ? `Your open dashboard is unchanged and still holds your edits; saving it will overwrite the broken ${target}.`
      : 'Your open dashboard is unchanged and still holds your edits.';
    await alertHostDialog({
      title: 'Discard Failed',
      message: `${sentence} ${details}`
    });
  };

  if (content === null) {
    if (effectiveSource !== 'unbound') {
      const reason =
        effectiveSource === 'file'
          ? 'Could not re-read the dashboard file from disk.'
          : 'Could not find the dashboard in cloud documents.';
      await warnDiscardFailed(reason, false);
      return;
    }
    store.createDashboard(
      tabId,
      context?.defaultConnectionId ?? tab?.connectionId ?? undefined,
      context?.defaultDatabase ?? tab?.database
    );
    return;
  }

  const validation = validateDashboardJson(content, effectiveSource === 'file' ? 'file' : 'cloud');
  if (!validation.ok) {
    await warnDiscardFailed(validation.error, true);
    return;
  }

  store.loadDashboard(tabId, validation.doc);
}
