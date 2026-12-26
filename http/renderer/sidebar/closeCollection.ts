import { getHostTabs } from '@host/renderer/cloudDocuments';
import { closeTabs, dropTabs } from '@host/renderer/tabs';
import { hostDialogs } from '@host/renderer/uiState';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { errorMessage } from '@shared/utils/errors';
import { flushCollection } from '../collections/collectionAutosave';
import { getOpenCollection } from '../collections/collections.store';
import { changeSidebar, EMPTY_SIDEBAR_VIEW } from '../collections/collectionViews.store';
import { tabCollectionId } from '../collections/collectionTabs';

/**
 * Closes a collection with everything that is open of it. Its Requests tab goes last, and only when the user kept no other
 * tab open: with it the collection itself is closed, which ends its mock server.
 */
export async function closeCollection(collectionId: string): Promise<void> {
  const tabIds = (isOwn: boolean) =>
    getHostTabs()
      .filter(
        tab =>
          tabCollectionId(tab) === collectionId &&
          (tab.extension?.kind === COLLECTION_TYPE) === isOwn
      )
      .map(({ id }) => id);
  const others = tabIds(false);
  if (others.length > 0) await closeTabs(others);
  if (tabIds(false).length > 0) return;
  try {
    // Removing the tab does not save, as closing one does.
    if (getOpenCollection(collectionId)) await flushCollection(collectionId);
  } catch (err) {
    await hostDialogs.alert({
      title: 'Could not save the collection',
      message: `It stays open, so that nothing is lost. ${errorMessage(err)}`
    });
    return;
  }
  // Edits made meanwhile are saved with the others, but a tab can have been opened.
  if (tabIds(false).length > 0) return;
  changeSidebar(collectionId, EMPTY_SIDEBAR_VIEW);
  dropTabs(tabIds(true));
}
