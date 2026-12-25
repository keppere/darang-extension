import { hostDialogs, writeHostClipboardText } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type {
  HttpCollection,
  HttpRequestTemplate,
  HttpScripts
} from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { signInOf } from '@ext/http/shared/signIn';
import type { CopiedCurl } from '@ext/http/shared/transfer/curlWithValues';
import { exportNoteText } from '@ext/http/shared/transfer/importResult';
import { writeCurl } from '@ext/http/shared/transfer/writeCurl';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { httpApi } from '../http.api';
import type { RequestRef } from '../request/sends.store';

/** A request with the sign-in it gets from the folders and the collection around it: a command or a program stands alone. */
export function standaloneRequest({ collectionId, requestId }: RequestRef):
  | {
      name: string;
      collection: HttpCollection;
      request: HttpRequestTemplate;
      scripts?: HttpScripts;
    }
  | undefined {
  const collection = getOpenCollection(collectionId)?.collection;
  const item = collection && findRequest(collection, requestId);
  if (!item) return undefined;
  return {
    name: item.name,
    collection,
    request: { ...item.request, auth: signInOf(collection, requestId) },
    scripts: item.scripts
  };
}

async function copyWithReferences(ref: RequestRef): Promise<CopiedCurl | undefined> {
  const found = standaloneRequest(ref);
  if (!found) return undefined;
  const result = writeCurl(found.request);
  if (!result.ok) return result;
  const { success, error } = await writeHostClipboardText(result.command);
  if (!success) return { ok: false, message: error ?? 'The clipboard could not be used.' };
  return { ok: true, notes: result.notes.map(exportNoteText) };
}

async function copyWithValues(ref: RequestRef): Promise<CopiedCurl | undefined> {
  const found = standaloneRequest(ref);
  if (!found) return undefined;
  return httpApi.copyCurlWithValues({
    environmentId: getCollectionView(ref.collectionId).environmentId,
    requestId: ref.requestId,
    request: found.request,
    collectionVariables: found.collection.variables
  });
}

/** Copies a request as a cURL command. `withValues` has main fill in variables and secrets, which this window never sees. */
export async function copyAsCurl(
  ref: RequestRef,
  { withValues = false }: { withValues?: boolean } = {}
): Promise<void> {
  try {
    const copied = await (withValues ? copyWithValues(ref) : copyWithReferences(ref));
    if (!copied) return;
    if (!copied.ok) {
      await hostDialogs.alert({ title: 'Nothing was copied', message: copied.message });
    } else if (copied.notes.length > 0) {
      await hostDialogs.alert({
        title: 'The cURL command was copied',
        message: copied.notes.join('\n')
      });
    }
  } catch (err) {
    await hostDialogs.alert({ title: 'Nothing was copied', message: errorMessage(err) });
  }
}
