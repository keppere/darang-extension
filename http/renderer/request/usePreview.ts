import { useEffect, useState } from 'react';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpPreview } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';

const log = rootLog.child('http-preview');
const TYPING_PAUSE_MS = 400;

/**
 * What the request would send, or what is wrong with it, once the user stops typing. The last answer stays until the
 * next one, and is dropped with the request it is about.
 */
export function usePreview(
  collection: HttpCollection,
  requestId: string,
  environmentId: string | undefined
): HttpPreview | undefined {
  const environments = useEnvironmentsStore(s => s.environments);
  const [preview, setPreview] = useState<{ requestId: string; preview: HttpPreview }>();
  useEffect(() => {
    const item = findRequest(collection, requestId);
    if (!item) return undefined;
    let isCurrent = true;
    const timer = setTimeout(async () => {
      const next = await bestEffort(
        httpApi.preview({
          environmentId,
          requestId,
          request: { ...item.request, auth: signInOf(collection, requestId) },
          collectionVariables: collection.variables
        }),
        'preview a request',
        log
      );
      if (isCurrent) setPreview(next && { requestId, preview: next });
    }, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
    // A changed environment can change every answer.
  }, [collection, requestId, environmentId, environments]);
  return preview?.requestId === requestId ? preview.preview : undefined;
}
