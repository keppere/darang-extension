import { useEffect, useState } from 'react';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpCapturedValue, HttpPreview } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import type { SignInField } from '@ext/http/shared/variables';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { useHasTypedSignIn } from './heldCredentials.store';
import type { RequestRef } from './sends.store';

const log = rootLog.child('http-preview');
const TYPING_PAUSE_MS = 400;
/** What a sign-in calls the credential in it. */
const TYPED_FIELDS = new Set<SignInField>([
  'token',
  'key-value',
  'signing-key',
  'secret-access-key'
]);

/**
 * What the request would send, or what is wrong with it, once the user stops typing. The last answer stays until the
 * next one, and is dropped with the request and the environment it is about.
 */
export function usePreview(
  { collectionId, requestId }: RequestRef,
  collection: HttpCollection,
  environmentId: string | undefined,
  captured: readonly HttpCapturedValue[]
): HttpPreview | undefined {
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const key = `${requestId}/${environmentId ?? ''}`;
  const [preview, setPreview] = useState<{ key: string; preview: HttpPreview }>();
  useEffect(() => {
    const item = findRequest(collection, requestId);
    if (!item) return undefined;
    let isCurrent = true;
    const timer = setTimeout(() => {
      void bestEffort(
        httpApi.preview({
          environmentId,
          requestId,
          request: { ...item.request, auth: signInOf(collection, requestId) },
          collectionVariables: collection.variables
        }),
        'preview a request',
        log
      ).then(next => {
        if (isCurrent) setPreview(next && { key, preview: next });
      });
    }, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
    // A changed environment and a newly captured value can change every answer.
  }, [collection, requestId, environmentId, environment, captured, key]);
  const hasTypedSignIn = useHasTypedSignIn(collectionId, requestId);
  if (preview?.key !== key) return undefined;
  return hasTypedSignIn ? withoutTyped(preview.preview) : preview.preview;
}

/** Main is not told what was typed and is no secret yet, and misses it. It becomes one before the request is sent. */
function withoutTyped(preview: HttpPreview): HttpPreview | undefined {
  if (preview.ok) return preview;
  const problems = preview.problems.filter(
    problem => problem.kind !== 'sign-in-incomplete' || !TYPED_FIELDS.has(problem.missing)
  );
  return problems.length > 0 ? { ...preview, problems } : undefined;
}
