import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { getCloudSyncState, openHostCloudDocumentTab } from '@host/renderer/cloudDocuments';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import type { DraftHttpRequestAction, OpenHttpRequestAction } from '@ext/http/shared/ai';
import { COLLECTION_TYPE, emptyCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest } from '@ext/http/shared/collectionEdits';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { templateOf } from '@ext/http/shared/writtenRequest';
import { showInCollection } from './collections/collectionTabs';
import { findEnvironment, useEnvironmentsStore } from './environments.store';
import { saveScratchTo } from './request/saveScratch';
import { openScratch } from './request/scratch';

function collectionNamed(id: string) {
  const document = getCloudSyncState().documents.find(
    candidate => candidate.id === id && candidate.type === COLLECTION_TYPE
  );
  if (!document) throw new Error(`Collection "${id}" was not found.`);
  return document;
}

export function runOpenHttpRequest({
  collectionId,
  requestId
}: OpenHttpRequestAction): ExtensionAiOutcome {
  const { name, content } = collectionNamed(collectionId);
  if (requestId) showInCollection(collectionId, requestId);
  else openHostCloudDocumentTab(collectionId, name, COLLECTION_TYPE, content ?? '');
  return { collectionId, ...(requestId && { requestId }) };
}

/** Opens a request for the user to read and send. A credential in it would be saved and synced as plain text. */
export async function runDraftHttpRequest(
  action: DraftHttpRequestAction
): Promise<ExtensionAiOutcome> {
  const { name, notes, collectionId, environmentId } = action;
  const request = templateOf(action);
  const id = 'draft';
  const probe = editRequest(addRequest(emptyCollection(), { id, name }), id, () => request);
  if (findLiteralSecrets(probe).length > 0) {
    throw new Error(
      'The request holds a password, token or key. Leave it out: the user keeps it as a secret of the environment, and the request names it as {{name}}.'
    );
  }
  if (environmentId) {
    const environment = findEnvironment(
      useEnvironmentsStore.getState().environments,
      environmentId
    );
    if (!environment || !isInSelectedWorkspace(environment.projects)) {
      throw new Error(`HTTP environment "${environmentId}" was not found.`);
    }
  }
  if (collectionId) collectionNamed(collectionId);
  const draft = openScratch({ name, request, environmentId, notes });
  if (!collectionId) return { requestId: draft.requestId };
  await saveScratchTo(draft, collectionId);
  return { collectionId, requestId: draft.requestId };
}
