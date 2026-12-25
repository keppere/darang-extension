import { hostDialogs } from '@host/renderer/uiState';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { canChangeData } from '@ext/http/shared/production';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';

export const isProduction = (environment: HttpEnvironmentSummary | undefined): boolean =>
  environment?.environment === 'production';

type Sending = Pick<HttpSendRequest, 'environmentId' | 'request'>;

/** The production environment a request can change data in, when it wants to be asked about that. */
export function environmentToConfirm({
  environmentId,
  request
}: Sending): HttpEnvironmentSummary | undefined {
  const { environments } = useEnvironmentsStore.getState();
  const environment =
    environmentId === undefined ? undefined : findEnvironment(environments, environmentId);
  return isProduction(environment) &&
    environment?.asksBeforeChanges &&
    canChangeData(request.method)
    ? environment
    : undefined;
}

/** Answers whether to send it. */
export function confirmChange(
  { name }: HttpEnvironmentSummary,
  { request: { method, url } }: Sending
): Promise<boolean> {
  return hostDialogs.confirm({
    title: `Send to ${name}?`,
    message: `${name} is a production environment, and this request can change data there.\n\n${method.trim()} ${url}`,
    confirmText: 'Send',
    isDangerous: true
  });
}
