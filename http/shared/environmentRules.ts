import { isLoopbackHost } from '@shared/utils/localConnection';
import type { HttpVariable } from './collection.types';
import type { HttpEnvironment, HttpSecret } from './environment';
import type { HttpEnvironmentChange, HttpSecretName } from './environmentSummary';
import { fillProblemText } from './fillProblemText';
import { fillUrl } from './fillUrl';
import { hasProxyProblem, PROXY_URL_HINT, type HttpNetworkForm } from './networkForm';
import { originOf } from './origins';
import { routeProblems, type RouteProblem } from './route';
import { createVariableScope, VARIABLE_REFERENCE } from './variables';

export interface EnvironmentProblem {
  /** The part of the entry that is wrong; its name, when absent. */
  entryPart?: 'value';
  field:
    'baseUrl' | 'variables' | 'secrets' | 'allowedOrigins' | 'proxyUrl' | RouteProblem['field'];
  /** The variable or secret it is about. */
  entryId?: string;
  message: string;
}

const REFERENCEABLE = /^[^${}\r\n][^{}\r\n]{0,199}$/;

/** Whether `{{name}}` can stand for a variable or secret of an environment. */
export const isReferenceable = (name: string): boolean => nameProblem(name) === undefined;

function nameProblem(name: string): string | undefined {
  if (name === '') return 'Enter a name.';
  if (name === 'baseUrl') return 'baseUrl always means the base URL above.';
  return REFERENCEABLE.test(name)
    ? undefined
    : 'A name is at most 200 characters, holds no braces and does not start with $.';
}

/** Where only the use of a secret matters, its value is left out. */
const withPlaceholders = (secrets: readonly HttpSecretName[]): HttpSecret[] =>
  secrets.map(({ id, name }) => ({ id, name: name.trim(), value: 'secret' }));

function baseUrlProblem(
  baseUrl: string,
  variables: readonly HttpVariable[],
  secrets: readonly HttpSecretName[]
): string | undefined {
  if (baseUrl.trim() === '') return undefined;
  if (/[?#]/.test(baseUrl.replace(VARIABLE_REFERENCE, ''))) {
    return 'Leave out what follows a ? or #: requests add their path at the end of the base URL.';
  }
  const environment = {
    baseUrl: baseUrl.trim(),
    variables: variables.map(variable => ({ ...variable, name: variable.name.trim() })),
    secrets: withPlaceholders(secrets)
  };
  // As a request uses it, so that what saves can also be sent.
  const filled = fillUrl('{{baseUrl}}', [], createVariableScope({ environment }));
  return filled.ok ? undefined : fillProblemText(filled.problems[0]);
}

/** Everything that stops an environment from being saved. The dialog and main ask the same question. */
export function environmentProblems({
  baseUrl,
  variables,
  secrets,
  allowedOrigins,
  network
}: {
  baseUrl: string;
  variables: readonly HttpVariable[];
  secrets: readonly HttpSecretName[];
  allowedOrigins: readonly string[];
  network: HttpNetworkForm;
}): EnvironmentProblem[] {
  const problems: EnvironmentProblem[] = [];
  const secretNames = new Set<string>();
  for (const { id, name } of secrets) {
    const problem =
      nameProblem(name.trim()) ??
      (secretNames.has(name.trim()) ? 'Another secret has this name.' : undefined);
    if (problem) problems.push({ field: 'secrets', entryId: id, message: problem });
    secretNames.add(name.trim());
  }

  const variableNames = new Set<string>();
  for (const { id, name, enabled } of variables) {
    const isOn = enabled !== false;
    let problem = nameProblem(name.trim());
    if (!problem && isOn && secretNames.has(name.trim())) problem = 'A secret has this name.';
    if (!problem && isOn && variableNames.has(name.trim())) {
      problem = 'Another variable that is on has this name.';
    }
    if (problem) problems.push({ field: 'variables', entryId: id, message: problem });
    if (isOn) variableNames.add(name.trim());
  }

  // A wrong name is explained where it is, not at the base URL as well.
  const hasGoodName = ({ name }: { name: string }): boolean => isReferenceable(name.trim());
  const url = baseUrlProblem(baseUrl, variables.filter(hasGoodName), secrets.filter(hasGoodName));
  if (url) problems.push({ field: 'baseUrl', message: url });
  if (network.route?.kubeTunnel && baseUrl.trim() === '') {
    problems.push({
      field: 'baseUrl',
      message: 'Enter the address of the server: a route into a cluster leads only there.'
    });
  }
  const badOrigin = allowedOrigins.find(entry => originOf(entry) === undefined);
  if (badOrigin !== undefined) {
    problems.push({
      field: 'allowedOrigins',
      message: `"${badOrigin}" is not an address like https://auth.example.com.`
    });
  }
  if (hasProxyProblem(network)) problems.push({ field: 'proxyUrl', message: PROXY_URL_HINT });
  if (network.route) problems.push(...routeProblems(network.route));
  return problems;
}

/** The secrets after a change, or the first one that would have no value. */
export function changedSecrets(
  stored: readonly HttpSecret[],
  { secrets, removedSecretIds }: Pick<HttpEnvironmentChange, 'secrets' | 'removedSecretIds'>
): { ok: true; secrets: HttpSecret[] } | { ok: false; withoutValue: string } {
  const storedById = new Map(stored.map(secret => [secret.id, secret]));
  const gone = new Set([...removedSecretIds, ...secrets.map(({ id }) => id)]);
  const result = stored.filter(({ id }) => !gone.has(id));
  const changes = new Map(secrets.map(secret => [secret.id, secret]));
  for (const id of removedSecretIds) changes.delete(id);
  for (const { id, name, value } of changes.values()) {
    const current = storedById.get(id);
    const next = value ?? current?.value;
    if (next === undefined || next === '') return { ok: false, withoutValue: name.trim() };
    result.push({ ...current, id, name: name.trim(), value: next });
  }
  return { ok: true, secrets: result };
}

/**
 * Whether its base URL names this machine, which is another machine on every other device. With a route, the address is
 * read at the far end, which is the same everywhere.
 */
export function isLocalOnlyEnvironment(
  environment: Pick<HttpEnvironment, 'baseUrl' | 'variables' | 'secrets' | 'network'>
): boolean {
  if (environment.network.route) return false;
  // A secret cannot be part of the host, but its value could make the rest of the URL invalid.
  const secrets = withPlaceholders(environment.secrets);
  const scope = createVariableScope({ environment: { ...environment, secrets } });
  const filled = fillUrl('{{baseUrl}}', [], scope);
  return filled.ok && isLoopbackHost(new URL(filled.value.origin).hostname);
}
