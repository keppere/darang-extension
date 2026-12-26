import { useEffect } from 'react';
import {
  useCloudDocuments,
  useCloudSyncStatus,
  useHostSyncOrAuthBusy,
  useHostTabs
} from '@host/renderer/cloudDocuments';
import { startCollectionAutosave } from './collectionAutosave';
import { hasUnsavedEdits, useCollectionsStore } from './collections.store';
import { reconcileCollections } from './collectionSync';
import { syncTabTitles } from './collectionTabs';
import { moveOldRequests } from '../single/moveOldRequests';

/** Loads the collections the open tabs show, keeps them in step with what is stored, and saves their edits. */
export function useCollectionSync(authInitialized: boolean): void {
  const isBusy = useHostSyncOrAuthBusy();
  const tabs = useHostTabs();
  const documents = useCloudDocuments();
  const { hasLoaded, error } = useCloudSyncStatus();

  useEffect(() => startCollectionAutosave(), []);

  useEffect(
    () =>
      useCollectionsStore.subscribe(({ open }, previous) => {
        if (open === previous.open) return;
        syncTabTitles();
        // While it had unsaved edits, it did not follow what came from elsewhere.
        const isAnySaved = Object.entries(previous.open).some(
          ([id, entry]) => hasUnsavedEdits(entry) && open[id] && !hasUnsavedEdits(open[id])
        );
        if (isAnySaved) reconcileCollections();
      }),
    []
  );

  useEffect(() => {
    if (authInitialized && !isBusy) reconcileCollections();
  }, [authInitialized, isBusy, tabs, documents, hasLoaded, error]);

  useEffect(() => {
    if (authInitialized && !isBusy && hasLoaded) void moveOldRequests();
  }, [authInitialized, isBusy, hasLoaded]);
}
