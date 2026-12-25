import type { HttpVariable } from '@ext/http/shared/collection.types';
import { DEFAULT_NETWORK, type SecretValue } from '@ext/http/shared/environment';
import { environmentProblems, isReferenceable } from '@ext/http/shared/environmentRules';
import { networkFormOf } from '@ext/http/shared/networkForm';

export interface EnvironmentToSave {
  baseUrl: string;
  variables: HttpVariable[];
  secrets: SecretValue[];
  /** What was changed or left out so that it can be saved, as sentences. */
  notes: string[];
}

const counted = (count: number, one: string, many: string): string =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

/**
 * Shapes what a file says about an environment into one Darang can save. A file may name things twice, leave names out,
 * or call a variable `baseUrl`, which in Darang is the environment's own setting.
 */
export function environmentToSave({
  baseUrl: givenBaseUrl = '',
  variables: given,
  secrets: givenSecrets
}: {
  baseUrl?: string;
  variables: readonly HttpVariable[];
  secrets: readonly SecretValue[];
}): EnvironmentToSave {
  const notes: string[] = [];
  const namedSecrets = givenSecrets.map(({ name, value }) => ({ name: name.trim(), value }));
  const usableSecrets = namedSecrets.filter(
    ({ name, value }) => value !== '' && isReferenceable(name)
  );
  const secrets = [...new Map(usableSecrets.map(secret => [secret.name, secret])).values()];
  if (namedSecrets.some(({ name }) => name === 'baseUrl')) {
    notes.push('Left out the secret "baseUrl": Darang uses that name itself.');
  }
  const unusableSecrets = namedSecrets.filter(
    ({ name }) => name !== 'baseUrl' && !isReferenceable(name)
  ).length;
  if (unusableSecrets > 0) {
    notes.push(
      `Left out ${counted(unusableSecrets, 'secret', 'secrets')} without a name that can be used in {{…}}.`
    );
  }
  const secretNames = new Set(secrets.map(({ name }) => name));

  const isOn = ({ enabled }: HttpVariable): boolean => enabled !== false;
  const named = given.map(variable => ({ ...variable, name: variable.name.trim() }));
  const ownBaseUrl = named.filter(variable => variable.name === 'baseUrl' && isOn(variable)).at(-1);
  let baseUrl = (givenBaseUrl || ownBaseUrl?.value || '').trim();

  const usable = named.filter(({ name }) => isReferenceable(name));
  const unusable = named.filter(
    ({ name, value }) => name !== 'baseUrl' && !isReferenceable(name) && name + value !== ''
  ).length;
  if (unusable > 0) {
    notes.push(
      `Left out ${counted(unusable, 'variable', 'variables')} without a name that can be used in {{…}}.`
    );
  }

  // The last of a name counts where these files come from.
  const lastOf = new Map(usable.filter(isOn).map(variable => [variable.name, variable]));
  const variables = usable.map(variable =>
    isOn(variable) && (secretNames.has(variable.name) || lastOf.get(variable.name) !== variable)
      ? { ...variable, enabled: false }
      : variable
  );
  const turnedOff = variables.filter((variable, index) => variable !== usable[index]).length;
  if (turnedOff > 0) {
    notes.push(
      `Turned off ${counted(turnedOff, 'variable', 'variables')} whose name is used more than once.`
    );
  }

  const [problem] = environmentProblems({
    baseUrl,
    variables,
    secrets: secrets.map(({ name }) => ({ id: name, name })),
    allowedOrigins: [],
    network: networkFormOf(DEFAULT_NETWORK)
  }).filter(({ field }) => field === 'baseUrl');
  if (problem) {
    baseUrl = '';
    notes.push(
      'Left out the base URL, because it cannot be used as it is. Enter it in the environment.'
    );
  }
  return { baseUrl, variables, secrets, notes };
}
