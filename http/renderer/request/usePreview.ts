import { useEffect, useState } from 'react';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { valueField } from '@ext/http/shared/credentialFields';
import type { ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import type { HttpCapturedValue, HttpPreview } from '@ext/http/shared/send.types';
import { signInOf } from '@ext/http/shared/signIn';
import type { SignInField } from '@ext/http/shared/variables';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { useIsMissing } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import {
  useHasTypedSignIn,
  useHeldCredentials,
  type HeldCredentials
} from './heldCredentials.store';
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
  { environmentId, values }: ItemEnvironment,
  captured: readonly HttpCapturedValue[]
): HttpPreview | undefined {
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const isMissing = useIsMissing(environmentId);
  const key = `${requestId}/${environmentId ?? ''}`;
  const [preview, setPreview] = useState<{
    key: string;
    request: HttpRequestTemplate;
    preview: HttpPreview;
  }>();
  useEffect(() => {
    const item = findRequest(collection, requestId);
    if (!item || isMissing) return undefined;
    let isCurrent = true;
    const timer = setTimeout(() => {
      void bestEffort(
        httpApi.preview({
          environmentId,
          requestId,
          request: { ...item.request, auth: signInOf(collection, requestId) },
          collectionVariables: collection.variables,
          values
        }),
        'preview a request',
        log
      ).then(next => {
        if (isCurrent) setPreview(next && { key, request: item.request, preview: next });
      });
    }, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
    // A changed environment and a newly captured value can change every answer.
  }, [collection, requestId, environmentId, environment, isMissing, values, captured, key]);
  const held = useHeldCredentials({ collectionId, itemId: requestId });
  const hasTypedSignIn = useHasTypedSignIn(collectionId, requestId);
  if (preview?.key !== key || isMissing) return undefined;
  const now = findRequest(collection, requestId)?.request;
  const isSameUrl = now?.url === preview.request.url && now.params === preview.request.params;
  const answer = withoutTyped(preview.preview, hasTypedSignIn, held);
  return isSameUrl ? answer : withoutUrlProblem(answer);
}

/** What was wrong with the address before it was typed on says nothing about the one that is there now. */
function withoutUrlProblem(preview: HttpPreview | undefined): HttpPreview | undefined {
  if (!preview || preview.ok) return preview;
  const problems = preview.problems.filter(
    ({ place, fieldId }) => place !== 'url' || fieldId !== undefined
  );
  return problems.length > 0 ? { ...preview, problems } : undefined;
}

/** Main is not told what was typed and is no secret yet, and misses it. It becomes one before the request is sent. */
function withoutTyped(
  preview: HttpPreview,
  hasTypedSignIn: boolean,
  held: HeldCredentials
): HttpPreview | undefined {
  if (preview.ok) return preview;
  const problems = preview.problems.filter(
    problem =>
      !(
        hasTypedSignIn &&
        problem.kind === 'sign-in-incomplete' &&
        TYPED_FIELDS.has(problem.missing)
      ) &&
      !(
        problem.kind === 'empty-credential' &&
        problem.fieldId !== undefined &&
        held[valueField(problem.fieldId)] !== undefined
      )
  );
  return problems.length > 0 ? { ...preview, problems } : undefined;
}
