import { getHostTabs, renameHostTab } from '@host/renderer/cloudDocuments';
import { log as rootLog } from '@host/renderer/log';
import type { CloudDocument } from '@shared/types/document.types';
import {
  hasSamePersistedContent,
  validateDashboardJson
} from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { dashboardTabDocId, dashboardTabFilePath } from '@ext/dashboard/renderer/dashboardTabRef';

const log = rootLog.child('dashboard-follow');

/**
 * Shows in every open dashboard without unsaved edits what is stored now: another window may have changed it, or a save was
 * merged with such a change. One with unsaved edits keeps them; its next save is merged.
 *
 * `newestSeen` holds the newest version so far, by document id: a list asked for before a save can still arrive after it.
 */
export function followStoredDashboards(
  documents: readonly CloudDocument[],
  newestSeen: Map<string, CloudDocument>
): void {
  const stored = new Map<string, CloudDocument>();
  const previousNames = new Map<string, string>();
  for (const document of documents) {
    if (document.type !== 'dashboard') continue;
    const seen = newestSeen.get(document.id);
    if (seen) previousNames.set(document.id, seen.name);
    if (seen && seen.updatedAt > document.updatedAt) continue;
    stored.set(document.id, document);
    newestSeen.set(document.id, document);
  }
  for (const tab of getHostTabs()) {
    if (tab.extension?.kind !== 'dashboard' || dashboardTabFilePath(tab)) continue;
    const document = stored.get(dashboardTabDocId(tab) ?? '');
    if (!document) continue;
    if (
      document.name !== tab.title &&
      (previousNames.get(document.id) ?? tab.title) === tab.title
    ) {
      renameHostTab(tab.id, document.name);
    }

    const { dashboards, savedTexts, isDirty, loadDashboard } = useDashboardStore.getState();
    const shown = dashboards[tab.id];
    if (!shown) continue;
    if (isDirty(tab.id) || !document.content || document.content === savedTexts[tab.id]) continue;
    const validation = validateDashboardJson(document.content, 'cloud');
    if (!validation.ok) {
      log.error('A stored dashboard could not be read', validation.error, { tabId: tab.id });
      continue;
    }
    if (hasSamePersistedContent(shown, validation.doc)) continue;
    loadDashboard(tab.id, validation.doc, document.content);
  }
}
