import { isBlankScript } from '@ext/http/shared/scripts/scriptTexts';
import type { HttpPreview, RequestProblem } from '@ext/http/shared/send.types';
import { valueField } from '@ext/http/shared/credentialFields';
import type { SignInField } from '@ext/http/shared/variables';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { httpApi } from '../http.api';
import { getHeldCredentials, hasTypedSignIn, type HeldCredentials } from './heldCredentials.store';
import type { Sending } from './sendingOf';
import type { RequestRef } from './sends.store';

const log = rootLog.child('http-preview');

/** What a sign-in calls the credential in it. */
const TYPED_FIELDS = new Set<SignInField>([
  'token',
  'key-value',
  'signing-key',
  'secret-access-key'
]);

/** Main is not told what was typed and is no secret yet, and misses it. It becomes one before the request is sent. */
export function withoutTyped(
  preview: HttpPreview,
  isSignInTyped: boolean,
  held: HeldCredentials
): HttpPreview | undefined {
  if (preview.ok) return preview;
  const problems = preview.problems.filter(
    problem =>
      !(
        isSignInTyped &&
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

/**
 * What keeps a request from being sent, as far as that is known before. Main looks again when it sends: that nothing is found here
 * allows nothing.
 */
export async function knownProblems(
  { collectionId, requestId }: RequestRef,
  { chosen: _, download: _download, ...request }: Sending
): Promise<RequestProblem[]> {
  // It can still set what is missing.
  if (!isBlankScript(request.scripts?.before?.text)) return [];
  const preview = await bestEffort(httpApi.preview(request), 'look for problems', log);
  if (!preview) return [];
  const held = getHeldCredentials({ collectionId, itemId: requestId });
  const left = withoutTyped(preview, hasTypedSignIn(collectionId, requestId), held);
  return left?.ok === false ? left.problems : [];
}
