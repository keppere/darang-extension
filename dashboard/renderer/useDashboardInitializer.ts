import { useEffect, useRef } from 'react';
import {
  getHostTabs,
  useAuthLoading,
  useCloudDocuments,
  useCloudSyncStatus,
  useHostTabs
} from '@host/renderer/cloudDocuments';
import { readLocalFile } from '@host/renderer/files';
import { validateDashboardJson } from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { startDashboardAutosave } from '@ext/dashboard/renderer/dashboardAutosave';
import { followStoredDashboards } from '@ext/dashboard/renderer/followStoredDashboards';
import { dashboardTabDocId, dashboardTabFilePath } from '@ext/dashboard/renderer/dashboardTabRef';
import type { CloudDocument } from '@shared/types/document.types';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('dashboard-init');

/**
 * Loads the document behind every dashboard tab into the dashboard store, and saves the edits made there.
 *
 * A tab bound to a file or a cloud document that fails to load gets a load error (with Retry in the
 * editor) and **never** an empty document: an empty dashboard would be saved over the real one.
 */
export function useDashboardInitializer(authInitialized: boolean) {
  const loadingAuth = useAuthLoading();
  const tabs = useHostTabs();
  const cloudDocs = useCloudDocuments();
  const { hasLoaded: cloudHasLoaded, error: cloudError } = useCloudSyncStatus();
  const loadErrors = useDashboardStore(s => s.loadErrors);

  /** Tabs with a file read in flight. Survives effect re-runs so StrictMode reads each file once. */
  const inFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => startDashboardAutosave(), []);

  const newestSeenRef = useRef(new Map<string, CloudDocument>());
  useEffect(() => followStoredDashboards(cloudDocs, newestSeenRef.current), [cloudDocs]);

  // Re-load/initialize dashboard documents reactively when dashboard tabs are added or restored
  useEffect(() => {
    if (!authInitialized || loadingAuth) return;

    // Set by the cleanup: this run was superseded, so its closed-over `tabs` and `cloudDocs`
    // are stale and it must not make further decisions from them. A file read it already
    // started still lands (see `canApply`), because the next run skips tabs that are in flight.
    let cancelled = false;

    // Reads the stores, never this run's snapshot: the tab must still exist and have no document.
    const canApply = (tabId: string) =>
      getHostTabs().some(t => t.id === tabId) && !useDashboardStore.getState().dashboards[tabId];

    const setLoadError = (tabId: string, message: string) => {
      if (canApply(tabId)) useDashboardStore.getState().setLoadError(tabId, message);
    };

    const loadFromText = (tabId: string, raw: string, source: 'file' | 'cloud') => {
      const validation = validateDashboardJson(raw, source);
      if (!canApply(tabId)) return;
      if (validation.ok) {
        useDashboardStore.getState().loadDashboard(tabId, validation.doc, raw);
      } else {
        useDashboardStore.getState().setLoadError(tabId, validation.error);
      }
    };

    const loadMissingDashboards = async () => {
      for (const tab of tabs) {
        if (cancelled) break;
        if (tab.extension?.kind !== 'dashboard') continue;

        const { dashboards, loadErrors: currentLoadErrors } = useDashboardStore.getState();
        // Already loaded, or failed (the editor's Retry clears the error and re-runs this effect)
        if (dashboards[tab.id] || currentLoadErrors[tab.id]) continue;

        const filePath = dashboardTabFilePath(tab);
        const cloudDocumentId = dashboardTabDocId(tab);

        try {
          if (filePath) {
            if (inFlightRef.current.has(tab.id)) continue;
            inFlightRef.current.add(tab.id);
            try {
              const raw = await readLocalFile(filePath);
              loadFromText(tab.id, raw, 'file');
            } finally {
              inFlightRef.current.delete(tab.id);
            }
          } else if (cloudDocumentId) {
            if (cloudHasLoaded) {
              const cloudDoc = cloudDocs.find(d => d.id === cloudDocumentId);
              if (!cloudDoc) {
                setLoadError(
                  tab.id,
                  cloudError
                    ? `This dashboard could not be loaded from your workspace: ${cloudError}`
                    : 'This dashboard was not found in your workspace. It may have been deleted on another device.'
                );
              } else if (cloudDoc.content === null || cloudDoc.content === undefined) {
                // An empty string is a document that was never saved; a missing body is a partial
                // payload, and loading it as empty would overwrite the real dashboard on save.
                setLoadError(tab.id, 'The saved copy of this dashboard has no content.');
              } else {
                loadFromText(tab.id, cloudDoc.content || '{"widgets":[]}', 'cloud');
              }
            } else if (cloudError) {
              setLoadError(tab.id, cloudError);
            }
            // else: the cloud document list has not loaded yet, so the tab stays pending
          } else if (canApply(tab.id)) {
            useDashboardStore
              .getState()
              .createDashboard(tab.id, tab.connectionId || undefined, tab.database);
          }
        } catch (err) {
          log.error('Failed to load dashboard for tab', err, { tabId: tab.id });
          setLoadError(tab.id, errorMessage(err));
        }
      }
    };

    void loadMissingDashboards();

    return () => {
      cancelled = true;
    };
  }, [tabs, cloudDocs, cloudHasLoaded, cloudError, loadErrors, authInitialized, loadingAuth]);
}
