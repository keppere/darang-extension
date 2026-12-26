import type { TextMark } from '@host/renderer/textEditor';
import type { HttpVariable } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpCapturedValue } from '@ext/http/shared/send.types';
import {
  createVariableScope,
  VARIABLE_REFERENCE,
  type VariableSources
} from '@ext/http/shared/variables';

/** Says where a name gets its value, or answers `undefined` for one that has none. */
export type VariableHint = (name: string) => string | undefined;

/** What of an environment gives names a value. One that is being edited has it too. */
export type VariablesOfEnvironment = Pick<
  HttpEnvironmentSummary,
  'baseUrl' | 'variables' | 'secrets'
>;

/** The window knows which secrets and captured values there are, and not what they hold. */
export const sourcesInWindow = (
  environment: VariablesOfEnvironment | undefined,
  collectionVariables: readonly HttpVariable[],
  captured: readonly Pick<HttpCapturedValue, 'name'>[],
  values: readonly HttpVariable[]
): VariableSources => ({
  values,
  captured: new Map(captured.map(({ name }) => [name, ''])),
  environment: environment && {
    baseUrl: environment.baseUrl,
    variables: environment.variables,
    secrets: environment.secrets.map(({ id, name }) => ({ id, name, value: '' }))
  },
  collection: { variables: collectionVariables }
});

export function variableHints(
  environment: HttpEnvironmentSummary | undefined,
  collectionVariables: readonly HttpVariable[],
  captured: readonly Pick<HttpCapturedValue, 'name'>[] = [],
  values: readonly HttpVariable[] = []
): VariableHint {
  const scope = createVariableScope(
    sourcesInWindow(environment, collectionVariables, captured, values)
  );
  return name => {
    const variable = scope(name);
    if (!variable) return undefined;
    if (variable.kind === 'secret') return `A secret of ${environment?.name ?? 'the environment'}`;
    if (variable.kind === 'captured') return 'A value captured from a reply';
    if (name.startsWith('$')) return `A new value for each request, such as ${variable.value}`;
    return variable.value === '' ? 'Empty' : variable.value;
  };
}

/** Marks every `{{variable}}` of a text. */
export function markVariables(text: string, hintOf: VariableHint): TextMark[] {
  return [...text.matchAll(VARIABLE_REFERENCE)].map(match => {
    const hint = hintOf(match[1].trim());
    return {
      start: match.index,
      end: match.index + match[0].length,
      isMissing: hint === undefined,
      hint: hint ?? 'This variable has no value.'
    };
  });
}

/** For a field that cannot draw marks: each of its variables with its value, a line each. */
export function variablesTitle(text: string, hintOf: VariableHint): string | undefined {
  const names = new Set([...text.matchAll(VARIABLE_REFERENCE)].map(match => match[1].trim()));
  if (names.size === 0) return undefined;
  return [...names].map(name => `{{${name}}}: ${hintOf(name) ?? 'has no value'}`).join('\n');
}
