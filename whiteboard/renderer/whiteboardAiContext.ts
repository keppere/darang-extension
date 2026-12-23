import { getCloudSyncState, getHostDocumentTab } from '@host/renderer/cloudDocuments';
import { formatWhiteboardSceneForAi } from '@ext/whiteboard/shared/aiContext';
import {
  getManagedWhiteboard,
  interpretWhiteboardContent
} from '@ext/whiteboard/renderer/tab/whiteboardSessionRegistry';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';

/**
 * Read an open whiteboard tab's current scene for AI context (`buildAppContext` and `read_tab`).
 * Returns `''` for an empty whiteboard, compact JSON when elements exist, or `undefined` if unreadable.
 */
export function readWhiteboardAiContent(tabId: string): string | undefined {
  const tab = getHostDocumentTab(tabId);
  if (!tab || tab.extension?.kind !== 'whiteboard') return undefined;

  const storeEntry = useWhiteboardStore.getState().entries[tabId];
  if (storeEntry?.loadError) return undefined;

  const managed = getManagedWhiteboard(tabId);
  if (managed) {
    return formatWhiteboardSceneForAi(managed.session.getScene(), {
      readOnly: managed.session.isReadOnly()
    });
  }

  if (tab.cloudDocumentId) {
    const cloudDoc = getCloudSyncState().documents.find(d => d.id === tab.cloudDocumentId);
    if (!cloudDoc) return undefined;
    const parsed = interpretWhiteboardContent(cloudDoc.content);
    if (parsed.status === 'error') return undefined;
    return formatWhiteboardSceneForAi(parsed.scene, {
      readOnly: parsed.status === 'readonly'
    });
  }

  return '';
}
