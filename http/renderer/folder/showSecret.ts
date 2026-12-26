import { parseCollection } from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { openRequestTab, showInCollection } from '../collections/collectionTabs';
import { closeFolderPlan, useFolderStore } from './folder.store';

/** Goes to the request, folder or collection a credential is in, where it can be made a secret of an environment. */
export function showSecret(collectionId: string, itemId: string | undefined): void {
  const parsed = parseCollection(useFolderStore.getState().session?.collection?.content ?? '');
  closeFolderPlan();
  if (itemId !== undefined && parsed.ok && findRequest(parsed.collection, itemId)) {
    openRequestTab(collectionId, itemId);
    return;
  }
  showInCollection(collectionId, itemId);
}
