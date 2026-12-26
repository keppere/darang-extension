import type { HttpField } from './collection.types';
import { holdsKnownToken, isCredentialName } from './transfer/credentialNames';
import { hasLiteralText, type FillProblem } from './variables';

/**
 * Whether a value of one request holds a credential as plain text, which would sync with the collection: under the name
 * of a secret, or of what is always one, only a reference may stand.
 */
export const holdsLiteralValue = (
  { name, value }: Pick<HttpField, 'name' | 'value'>,
  secretNames: ReadonlySet<string>
): boolean =>
  holdsKnownToken(value) ||
  (hasLiteralText(value) && (secretNames.has(name.trim()) || isCredentialName(name, value)));

export const secretNamesOf = (
  environment: { secrets: readonly { name: string }[] } | undefined
): Set<string> => new Set(environment?.secrets.map(({ name }) => name.trim()));

/** Main asks this for every send: a collection that syncs can hold anything. */
export const valueProblems = (
  values: readonly HttpField[] = [],
  environment: { secrets: readonly { name: string }[] } | undefined
): (FillProblem & { place: 'environment' })[] => {
  const secretNames = secretNamesOf(environment);
  return values
    .filter(value => value.enabled !== false && holdsLiteralValue(value, secretNames))
    .map(({ id, name }) => ({
      kind: 'literal-credential',
      name: name.trim(),
      fieldId: id,
      place: 'environment'
    }));
};
