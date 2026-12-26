import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { isQueriedInSql } from '@host/renderer/dialects';
import { getHostConnection } from '@host/renderer/query';
import type { DraftHttpChecksAction, DraftHttpScriptAction } from '@ext/http/shared/ai';
import { expectsTypedCredential } from '@ext/http/shared/checks/checkTexts';
import { draftedEntries } from '@ext/http/shared/checks/draftedChecks';
import {
  captureProblem,
  MAX_CAPTURES,
  MAX_CHECKS,
  type CapturePlace
} from '@ext/http/shared/checks/prepareChecks';
import type { HttpRequestItem, KnownCapture, KnownCheck } from '@ext/http/shared/collection.types';
import { editRequestItem, editScript } from '@ext/http/shared/collectionEdits';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { isBlankScript } from '@ext/http/shared/scripts/scriptTexts';
import { holdsKnownToken } from '@ext/http/shared/transfer/credentialNames';
import { holdsQuotedCredential } from '@ext/http/shared/transfer/quotedCredential';
import { flushCollection } from '../collections/collectionAutosave';
import { editCollection, getOpenCollection } from '../collections/collections.store';
import { currentItemEnvironment } from '../collections/itemEnvironments';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { noteForeign } from '../request/scripts/typedScripts';
import { askAboutDraft } from './drafts.store';
import { TYPED_CREDENTIAL } from './namedCollection';
import { requestNow, showRequest } from './openCollection';

/** Without an environment chosen, the names are still checked for what no environment allows. */
const ANY_ENVIRONMENT: NonNullable<CapturePlace['environment']> = {
  baseUrl: '',
  variables: [],
  secrets: []
};

function refuseCredentials(checks: readonly KnownCheck[], captures: readonly KnownCapture[]): void {
  const isTyped =
    checks.some(
      check =>
        expectsTypedCredential(check) ||
        (check.kind === 'database' && holdsQuotedCredential(check.query.text))
    ) || holdsKnownToken(JSON.stringify([checks, captures]));
  if (isTyped) throw new Error(TYPED_CREDENTIAL);
}

function refuseConnections(checks: readonly KnownCheck[]): void {
  for (const check of checks) {
    if (check.kind !== 'database') continue;
    const connection = getHostConnection(check.connectionId);
    if (!connection) throw new Error(`Connection "${check.connectionId}" was not found.`);
    if (!isQueriedInSql(connection.dialect)) {
      throw new Error(`"${connection.name}" is not asked in SQL, so no check can use it.`);
    }
  }
}

function refuseVariables(
  { collectionId, requestId }: Pick<DraftHttpChecksAction, 'collectionId' | 'requestId'>,
  captures: readonly KnownCapture[]
): void {
  const { environmentId, values } = currentItemEnvironment(collectionId, requestId);
  const { environments } = useEnvironmentsStore.getState();
  const environment =
    (environmentId === undefined ? undefined : findEnvironment(environments, environmentId)) ??
    ANY_ENVIRONMENT;
  const collectionVariables = getOpenCollection(collectionId)?.collection.variables ?? [];
  for (const { variable } of captures) {
    const problem = captureProblem(variable, { environment, collectionVariables, values });
    if (problem) throw new Error(`The variable "${variable}" cannot take a value. ${problem}`);
  }
}

function refuseTooMany(
  { checks = [], captures = [] }: HttpRequestItem,
  added: { checks: readonly KnownCheck[]; captures: readonly KnownCapture[] }
): void {
  if (checks.length + added.checks.length > MAX_CHECKS) {
    throw new Error(
      `A request has ${MAX_CHECKS} checks at most, and this one has ${checks.length}.`
    );
  }
  if (captures.length + added.captures.length > MAX_CAPTURES) {
    throw new Error(
      `A request saves ${MAX_CAPTURES} values at most, and this one saves ${captures.length}.`
    );
  }
}

/** Shows checks and captures to the user, and adds them to those the request has after a yes. */
export async function runDraftHttpChecks({
  collectionId,
  requestId,
  checks: draftedChecks,
  captures: draftedCaptures
}: DraftHttpChecksAction): Promise<ExtensionAiOutcome> {
  const added = draftedEntries({ checks: draftedChecks, captures: draftedCaptures });
  refuseCredentials(added.checks, added.captures);
  refuseConnections(added.checks);
  const refuse = (item: HttpRequestItem): void => {
    if (item.request.socket) {
      throw new Error('This request opens a WebSocket, which has no reply to check.');
    }
    refuseVariables({ collectionId, requestId }, added.captures);
    refuseTooMany(item, added);
  };
  const item = await showRequest(collectionId, requestId);
  refuse(item);
  const { name, checks = [], captures = [] } = item;
  const isAccepted = await askAboutDraft({
    kind: 'checks',
    requestName: name,
    ...added,
    present: { checks, captures }
  });
  if (!isAccepted) return 'cancelled';
  // Another device can have changed it while the question was open.
  refuse(requestNow(collectionId, requestId));
  editCollection(collectionId, collection =>
    editRequestItem(collection, requestId, now => ({
      ...now,
      checks: [...(now.checks ?? []), ...added.checks],
      captures: [...(now.captures ?? []), ...added.captures]
    }))
  );
  // The assistant's other tools read what is stored.
  await flushCollection(collectionId);
  return {
    collectionId,
    requestId,
    checks: added.checks.length,
    captures: added.captures.length
  };
}

/** Shows a script to the user, and saves it after a yes. That allows nothing: it is asked about at the next send. */
export async function runDraftHttpScript({
  collectionId,
  requestId,
  phase,
  script
}: DraftHttpScriptAction): Promise<ExtensionAiOutcome> {
  if (script.length > SCRIPT_LIMITS.code) {
    throw new Error(`A script has ${SCRIPT_LIMITS.code.toLocaleString('en')} characters at most.`);
  }
  if (isBlankScript(script)) throw new Error('There is nothing in that script.');
  if (holdsQuotedCredential(script)) throw new Error(TYPED_CREDENTIAL);
  const refuse = ({ request }: HttpRequestItem): void => {
    if (request.socket && phase === 'after') {
      throw new Error('This request opens a WebSocket, which has no reply to run a script after.');
    }
  };
  const item = await showRequest(collectionId, requestId);
  refuse(item);
  const present = item.scripts?.[phase]?.text;
  const isAccepted = await askAboutDraft({
    kind: 'script',
    requestName: item.name,
    phase,
    text: script,
    replaced: isBlankScript(present) ? undefined : present
  });
  if (!isAccepted) return 'cancelled';
  const now = requestNow(collectionId, requestId);
  refuse(now);
  if (now.scripts?.[phase]?.text !== present) {
    throw new Error('The script of this request was changed while the question was open.');
  }
  // Before an editor shows it, which reports what the user then does with it.
  noteForeign(script);
  editCollection(collectionId, collection => editScript(collection, requestId, phase, script));
  await flushCollection(collectionId);
  return { collectionId, requestId, runsAfterUserAllowsIt: true };
}
