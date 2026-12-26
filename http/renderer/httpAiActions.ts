import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { openHostCloudDocumentTab } from '@host/renderer/cloudDocuments';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import type { DraftHttpRequestAction, OpenHttpRequestAction } from '@ext/http/shared/ai';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { historyTemplate } from '@ext/http/shared/historyTemplate';
import { holdsKnownToken } from '@ext/http/shared/transfer/credentialNames';
import { templateOf } from '@ext/http/shared/writtenRequest';
import { collectionNamed, TYPED_CREDENTIAL } from './assistant/namedCollection';
import { openRequestTab } from './collections/collectionTabs';
import { findEnvironment, useEnvironmentsStore } from './environments.store';
import { chooseEnvironment, getCollectionView } from './collections/collectionViews.store';
import { addRequestTo, openNewRequest } from './single/newRequest';

export function runOpenHttpRequest({
  collectionId,
  requestId
}: OpenHttpRequestAction): ExtensionAiOutcome {
  const { name, content } = collectionNamed(collectionId);
  if (requestId) openRequestTab(collectionId, requestId);
  else openHostCloudDocumentTab(collectionId, name, COLLECTION_TYPE, content ?? '');
  return { collectionId, ...(requestId && { requestId }) };
}

/** Opens a request for the user to read and send. A credential in it would be saved and synced as plain text. */
export async function runDraftHttpRequest(
  action: DraftHttpRequestAction
): Promise<ExtensionAiOutcome> {
  const { name, notes, collectionId, environmentId } = action;
  const request = templateOf(action);
  const hasToken = [name, notes ?? '', JSON.stringify(request)].some(holdsKnownToken);
  if (hasToken || historyTemplate(request).hidden.length > 0) {
    throw new Error(TYPED_CREDENTIAL);
  }
  if (environmentId) {
    const environment = findEnvironment(
      useEnvironmentsStore.getState().environments,
      environmentId
    );
    if (!environment || !isInSelectedWorkspace(environment.projects)) {
      throw new Error(`API environment "${environmentId}" was not found.`);
    }
  }
  if (collectionId) collectionNamed(collectionId);
  const docs = notes ? { markdown: notes } : undefined;
  if (!collectionId) return { ...(await openNewRequest({ name, request, environmentId, docs })) };
  const draft = await addRequestTo(collectionId, { name, request, docs });
  if (environmentId && getCollectionView(collectionId).environmentId === undefined) {
    chooseEnvironment(collectionId, environmentId);
  }
  return { ...draft };
}
