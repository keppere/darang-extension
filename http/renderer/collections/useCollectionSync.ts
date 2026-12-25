import { useEffect } from 'react';
import {
  useAuthLoading,
  useCloudDocuments,
  useCloudSyncStatus,
  useHostTabs
} from '@host/renderer/cloudDocuments';
import { startCollectionAutosave } from './collectionAutosave';
import { useCollectionsStore } from './collections.store';
import { reconcileCollections } from './collectionSync';
import { syncRequestTabTitles } from './collectionTabs';

/** Loads the collections the open tabs show, keeps them in step with what is stored, and saves their edits. */
export function useCollectionSync(authInitialized: boolean): void {
  const isAuthLoading = useAuthLoading();
  const tabs = useHostTabs();
  const documents = useCloudDocuments();
  const { hasLoaded, error } = useCloudSyncStatus();

  useEffect(() => startCollectionAutosave(), []);

  useEffect(
    () =>
      useCollectionsStore.subscribe(({ open }, previous) => {
        if (open !== previous.open) syncRequestTabTitles();
      }),
    []
  );

  useEffect(() => {
    if (authInitialized && !isAuthLoading) reconcileCollections();
  }, [authInitialized, isAuthLoading, tabs, documents, hasLoaded, error]);
}
