import { hostDialogs } from '@host/renderer/uiState';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { canChangeData } from '@ext/http/shared/production';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { shownUrl } from '@ext/http/shared/urlParams';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';

export const isProduction = (environment: HttpEnvironmentSummary | undefined): boolean =>
  environment?.environment === 'production';

type Sending = Pick<HttpSendRequest, 'environmentId' | 'request'>;

const listed = (environmentId: string): HttpEnvironmentSummary | undefined =>
  findEnvironment(useEnvironmentsStore.getState().environments, environmentId);

/** Lists the environment of a request that is sent before the window has its list, or rejects when there is none. */
export async function ensureListed({
  environmentId
}: Pick<Sending, 'environmentId'>): Promise<void> {
  if (environmentId === undefined || listed(environmentId)) return;
  await useEnvironmentsStore.getState().load();
  if (!listed(environmentId)) {
    throw new Error('The environment of this request was not found. Choose another one.');
  }
}

/** The production environment a request can change data in, when it wants to be asked about that. */
export function environmentToConfirm({
  environmentId,
  request
}: Sending): HttpEnvironmentSummary | undefined {
  const environment = environmentId === undefined ? undefined : listed(environmentId);
  return isProduction(environment) &&
    environment?.asksBeforeChanges &&
    (request.socket !== undefined || canChangeData(request.method))
    ? environment
    : undefined;
}

/** With the base URL the user knows the server by, and other variables by their names. */
const addressOf = (request: Sending['request'], baseUrl: string): string =>
  baseUrl === ''
    ? shownUrl(request)
    : shownUrl(request).replace(
        /^\s*\{\{\s*baseUrl\s*\}\}(\/?)/,
        (_, slash: string) => (slash ? baseUrl.replace(/\/$/, '') : baseUrl) + slash
      );

/** Answers whether to send it. */
export function confirmChange(
  { name, baseUrl }: HttpEnvironmentSummary,
  { request }: Sending
): Promise<boolean> {
  const address = addressOf(request, baseUrl);
  if (request.socket) {
    return hostDialogs.confirm({
      title: `Connect to ${name}?`,
      message: `${name} is a production environment, and each message you send can change data there. You are asked once, when you connect.\n\n${address}`,
      confirmText: 'Connect',
      isDangerous: true
    });
  }
  return hostDialogs.confirm({
    title: `Send to ${name}?`,
    message: `${name} is a production environment, and this request can change data there.\n\n${request.method.trim()} ${address}`,
    confirmText: 'Send',
    isDangerous: true
  });
}
