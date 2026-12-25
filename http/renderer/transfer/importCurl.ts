import { hostDialogs } from '@host/renderer/dialogs';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { looksLikeCurl } from '@ext/http/shared/transfer/looksLikeCurl';
import { getOpenCollection } from '../collections/collections.store';
import { httpApi } from '../http.api';
import type { RequestRef } from '../request/sends.store';
import { openImport } from './import.store';
import { fillRequest } from './saveImported';

const log = rootLog.child('http-import');

/** Whether replacing it would lose something. */
export const holdsSomething = ({
  url,
  params,
  headers,
  body,
  auth
}: HttpRequestTemplate): boolean =>
  url.trim() !== '' ||
  params.length + headers.length > 0 ||
  body !== undefined ||
  (auth !== undefined && auth.kind !== 'inherit');

const requestOf = ({ collectionId, requestId }: RequestRef): HttpRequestTemplate | undefined => {
  const entry = getOpenCollection(collectionId);
  return entry && findRequest(entry.collection, requestId)?.request;
};

async function importInto(ref: RequestRef, text: string): Promise<void> {
  try {
    const preview = await httpApi.readImport(text);
    if (!preview) return;
    const request = requestOf(ref);
    const isPlain = preview.secrets.length + preview.notes.length === 0;
    if (!request || !isPlain || holdsSomething(request)) {
      openImport({ ref }, preview);
      return;
    }
    const { importId } = preview;
    const content = await httpApi.takeImport(importId, []);
    await bestEffort(httpApi.forgetImport(importId), 'let go of an import', log);
    if (content.kind === 'request') fillRequest(ref, content.request);
  } catch (err) {
    await hostDialogs.alert({
      title: 'Could not read the cURL command',
      message: errorMessage(err)
    });
  }
}

/**
 * For text pasted into a request's URL field. False when it is no cURL command, and belongs in the field. Otherwise it
 * fills the request, once the user has agreed when that request holds something or the command holds secrets.
 */
export function importCurlInto(ref: RequestRef, text: string): boolean {
  if (!looksLikeCurl(text)) return false;
  void importInto(ref, text);
  return true;
}
