import { hostDialogs } from '@host/renderer/uiState';
import type { HttpField } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { missingEnvironmentText } from '@ext/http/shared/itemEnvironment';
import { maskMarked, SECRET_MASK } from '@ext/http/shared/markedText';
import { canChangeData } from '@ext/http/shared/production';
import { shownUrl } from '@ext/http/shared/urlParams';
import { createVariableScope, fillText } from '@ext/http/shared/variables';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import type { Sending as WholeSending } from './sendingOf';

export const isProduction = (environment: HttpEnvironmentSummary | undefined): boolean =>
  environment?.environment === 'production';

type Sending = Pick<
  WholeSending,
  'environmentId' | 'request' | 'chosen' | 'values' | 'collectionVariables'
>;

const listed = (environmentId: string | undefined): HttpEnvironmentSummary | undefined =>
  environmentId === undefined
    ? undefined
    : findEnvironment(useEnvironmentsStore.getState().environments, environmentId);

/** Which of the environments are there, and which are production: what an answer of the user was about. */
export const environmentStates = (ids: Iterable<string | undefined>): string =>
  JSON.stringify(
    [...new Set(ids)].map(id => [id, listed(id) !== undefined, isProduction(listed(id))])
  );

/**
 * Lists the environment of a request that is sent before the window has its list, or rejects when there is none. One
 * that is not the collection's is always read anew: whether it is production must not be an old answer.
 */
export async function ensureListed({
  environmentId,
  chosen
}: Pick<Sending, 'environmentId' | 'chosen'>): Promise<void> {
  if (environmentId === undefined) return;
  const isOther = chosen !== undefined && chosen.outerId !== environmentId;
  if (!isOther && listed(environmentId)) return;
  await useEnvironmentsStore.getState().load();
  if (!listed(environmentId)) {
    throw new Error(missingEnvironmentText(chosen?.source ?? { kind: 'outer' }));
  }
}

/** The server as the user knows it: what is before the path filled in, and the rest by the names of its variables. */
function addressOf(
  { request, values, collectionVariables }: Sending,
  environment: HttpEnvironmentSummary
): string {
  const url = shownUrl(request).trim();
  const [server] = /^(?:[a-z][a-z\d+.-]*:\/\/)?(?:\{\{[^{}]*\}\}|[^/?#])*/i.exec(url) ?? [''];
  const masked = (field: Pick<HttpField, 'id' | 'name'>) => ({ ...field, value: SECRET_MASK });
  const filled = fillText(
    server,
    createVariableScope({
      values,
      environment: { ...environment, secrets: environment.secrets.map(masked) },
      collection: { variables: collectionVariables }
    })
  );
  return filled.ok ? maskMarked(filled.value) + url.slice(server.length) : url;
}

interface Question {
  title: string;
  /** Why it is asked. */
  reason: string;
  isAboutConnection: boolean;
}

/** Why the user has to say yes first: production is where data changes, or where one does not expect to be or not to be. */
function questionOf(
  { environmentId, request, chosen }: Sending,
  environment: HttpEnvironmentSummary
): Question | undefined {
  const { name } = environment;
  const isAboutConnection = request.socket !== undefined;
  const title = isAboutConnection ? `Connect to ${name}?` : `Send to ${name}?`;
  const canChange = isAboutConnection || canChangeData(request.method);
  const changes = isAboutConnection
    ? `${name} is a production environment, and each message you send can change data there. You are asked once, when you connect.`
    : `${name} is a production environment, and this request can change data there.`;
  if (chosen && chosen.outerId !== environmentId) {
    const outer = listed(chosen.outerId);
    if (isProduction(environment) || isProduction(outer)) {
      const { source } = chosen;
      const who = source.kind === 'folder' ? `The folder “${source.name}”` : 'This request';
      const other = outer
        ? `not ${outer.name}${isProduction(outer) ? ', a production environment,' : ''} as chosen around it`
        : chosen.outerId === undefined
          ? 'and no environment is chosen around it'
          : 'and the one chosen around it is not on this device';
      const effect = !isProduction(environment)
        ? ''
        : canChange
          ? ` ${changes}`
          : ` ${name} is a production environment.`;
      return {
        title,
        reason: `${who} names its own environment: this goes to ${name}, ${other}.${effect}`,
        isAboutConnection
      };
    }
  }
  return isProduction(environment) && environment.asksBeforeChanges && canChange
    ? { title, reason: changes, isAboutConnection }
    : undefined;
}

/** Whether `confirmSend` would ask. */
export function needsConfirm(sending: Sending): boolean {
  const environment = listed(sending.environmentId);
  return environment !== undefined && questionOf(sending, environment) !== undefined;
}

/** Asks what must be asked about production, in one question at most, and answers whether to send. */
export async function confirmSend(sending: Sending): Promise<boolean> {
  const environment = listed(sending.environmentId);
  const question = environment && questionOf(sending, environment);
  if (!question) return true;
  const { title, reason, isAboutConnection } = question;
  const address = addressOf(sending, environment);
  const { method } = sending.request;
  return hostDialogs.confirm({
    title,
    message: `${reason}\n\n${isAboutConnection ? address : `${method.trim()} ${address}`}`,
    confirmText: isAboutConnection ? 'Connect' : 'Send',
    isDangerous: true
  });
}
