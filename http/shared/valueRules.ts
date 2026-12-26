import type { HttpField } from './collection.types';
import { withoutScheme } from './headers';
import { holdsKnownToken, isCredentialName } from './transfer/credentialNames';
import { hasLiteralText, parseTemplate, type FillProblem } from './variables';

/**
 * Whether a value of one request holds a credential as plain text, which would sync with the collection: under the name
 * of a secret, or of what is always one, only a reference may stand, with a scheme such as `Bearer` before it.
 */
export const holdsLiteralValue = (
  field: Pick<HttpField, 'name' | 'value'>,
  secretNames: ReadonlySet<string>
): boolean =>
  holdsKnownToken(field.value) ||
  (hasLiteralText(withoutScheme(field.value)) && isNamedAsCredential(field, secretNames));

export const isNamedAsCredential = (
  { name, value }: Pick<HttpField, 'name' | 'value'>,
  secretNames: ReadonlySet<string>
): boolean => secretNames.has(name.trim()) || isCredentialName(name, value);

export const secretNamesOf = (
  environment: { secrets: readonly { name: string }[] } | undefined
): Set<string> => new Set(environment?.secrets.map(({ name }) => name.trim()));

type ValueProblem = FillProblem & { place: 'environment' };

/** Main asks this for every send: a collection that syncs can hold anything. */
export const valueProblems = (
  values: readonly HttpField[] = [],
  environment: { secrets: readonly { name: string }[] } | undefined
): ValueProblem[] => {
  const secretNames = secretNamesOf(environment);
  return values.flatMap((value): ValueProblem[] => {
    if (value.enabled === false) return [];
    const name = value.name.trim();
    const place = 'environment';
    if (holdsLiteralValue(value, secretNames)) {
      return [{ kind: 'literal-credential', name, fieldId: value.id, place }];
    }
    const isReference = parseTemplate(value.value).some(({ kind }) => kind === 'variable');
    return secretNames.has(name) && !isReference
      ? [{ kind: 'empty-credential', name, fieldId: value.id, place }]
      : [];
  });
};
