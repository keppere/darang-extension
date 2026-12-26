import { getCloudSyncState, openHostCloudDocumentTab } from '@host/renderer/cloudDocuments';
import { COLLECTION_TYPE, parseCollection } from '@ext/http/shared/collectionDocument';
import { showInCollection } from '../collections/collectionTabs';
import { showSettings } from '../collections/collectionViews.store';
import { closeFolderPlan, useFolderStore } from './folder.store';

/** Goes to the request, folder or collection a credential is in, where it can be made a secret of an environment. */
export function showSecret(collectionId: string, itemId: string | undefined): void {
  const parsed = parseCollection(useFolderStore.getState().session?.collection?.content ?? '');
  closeFolderPlan();
  const item = parsed.ok ? parsed.collection.items.find(({ id }) => id === itemId) : undefined;
  if (itemId !== undefined && item?.kind !== 'folder') {
    showInCollection(collectionId, itemId);
    return;
  }
  const document = getCloudSyncState().documents.find(({ id }) => id === collectionId);
  if (!document) return;
  openHostCloudDocumentTab(collectionId, document.name, COLLECTION_TYPE, document.content ?? '');
  showSettings(collectionId, itemId);
}
