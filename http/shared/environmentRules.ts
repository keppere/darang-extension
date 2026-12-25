import { isLoopbackHost } from '@shared/utils/localConnection';
import type { HttpVariable } from './collection.types';
import type { HttpEnvironment, HttpSecret } from './environment';
import type { HttpEnvironmentChange, HttpSecretName } from './environmentSummary';
import { fillProblemText } from './fillProblemText';
import { fillUrl } from './fillUrl';
import { originOf } from './origins';
import { createVariableScope } from './variables';

export interface EnvironmentProblem {
  field: 'baseUrl' | 'variables' | 'secrets' | 'allowedOrigins';
  /** The variable or secret it is about. */
  entryId?: string;
  message: string;
}

const REFERENCEABLE = /^[^${}\r\n][^{}\r\n]{0,199}$/;

function nameProblem(name: string): string | undefined {
  if (name === '') return 'Enter a name.';
  if (name === 'baseUrl') return 'baseUrl always means the base URL above.';
  return REFERENCEABLE.test(name)
    ? undefined
    : 'A name is at most 200 characters, holds no braces and does not start with $.';
}

function baseUrlProblem(
  baseUrl: string,
  variables: readonly HttpVariable[],
  secrets: readonly HttpSecretName[]
): string | undefined {
  if (baseUrl.trim() === '') return undefined;
  // Only whether a secret is used matters here, so its value is not needed.
  const named = secrets.map(({ id, name }) => ({ id, name, value: 'secret' }));
  const environment = { baseUrl, variables: [...variables], secrets: named };
  const filled = fillUrl(baseUrl, [], createVariableScope({ environment }));
  return filled.ok ? undefined : fillProblemText(filled.problems[0]);
}

/** Everything that stops an environment from being saved. The dialog and main ask the same question. */
export function environmentProblems({
  baseUrl,
  variables,
  secrets,
  allowedOrigins
}: {
  baseUrl: string;
  variables: readonly HttpVariable[];
  secrets: readonly HttpSecretName[];
  allowedOrigins: readonly string[];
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

  const url = baseUrlProblem(baseUrl, variables, secrets);
  if (url) problems.push({ field: 'baseUrl', message: url });
  const badOrigin = allowedOrigins.find(entry => originOf(entry) === undefined);
  if (badOrigin !== undefined) {
    problems.push({
      field: 'allowedOrigins',
      message: `"${badOrigin}" is not an address like https://auth.example.com.`
    });
  }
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
  for (const { id, name, value } of secrets) {
    const current = storedById.get(id);
    const next = value ?? current?.value;
    if (next === undefined || next === '') return { ok: false, withoutValue: name.trim() };
    result.push({ ...current, id, name: name.trim(), value: next });
  }
  return { ok: true, secrets: result };
}

/** Whether its base URL names this machine, which is another machine on every other device. */
export function isLocalOnlyEnvironment(
  environment: Pick<HttpEnvironment, 'baseUrl' | 'variables' | 'secrets'>
): boolean {
  const filled = fillUrl(environment.baseUrl, [], createVariableScope({ environment }));
  return filled.ok && isLoopbackHost(new URL(filled.value.origin).hostname);
}
