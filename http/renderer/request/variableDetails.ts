import type { HttpField, HttpVariable } from '@ext/http/shared/collection.types';
import { valueField } from '@ext/http/shared/credentialFields';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { holdsLiteralValue, secretNamesOf } from '@ext/http/shared/valueRules';
import { createVariableScope, VARIABLE_REFERENCE } from '@ext/http/shared/variables';
import { sourcesInWindow } from './variableMarks';

/** Where a variable of a request gets its value. */
export type VariableOrigin =
  'request' | 'environment' | 'collection' | 'reply' | 'built-in' | 'nowhere';

export interface VariableDetail {
  origin: VariableOrigin;
  /** Its value, or what is said in place of one that is not shown. */
  text: string;
  isValue: boolean;
}

export interface VariablePlaces {
  environment: HttpEnvironmentSummary | undefined;
  collectionVariables: readonly HttpVariable[];
  captured: readonly { name: string }[];
  /** Those of the request itself. */
  values: readonly HttpField[] | undefined;
  /** Credentials that were typed into the request and are saved nowhere yet, by their field. */
  held: Readonly<Record<string, unknown>>;
}

const said = (origin: VariableOrigin, text: string): VariableDetail => ({
  origin,
  text,
  isValue: false
});

/** What a name stands for in a request, and who says so. The scope that main sends with decides, not a copy of its rules. */
export function variableDetail(name: string, places: VariablePlaces): VariableDetail {
  const { environment, collectionVariables, captured, values = [], held } = places;
  const all = sourcesInWindow(environment, collectionVariables, captured, values);
  const variable = createVariableScope(all)(name);
  if (!variable) return said('nowhere', 'It has no value');
  if (variable.kind === 'secret') return said('environment', 'A secret');
  if (variable.kind === 'captured') return said('reply', 'A value captured from a reply');
  if (name.startsWith('$')) {
    return said('built-in', `A new value for each request, such as ${variable.value}`);
  }
  const origin = createVariableScope({ values })(name)
    ? 'request'
    : createVariableScope({ environment: all.environment })(name)
      ? 'environment'
      : 'collection';
  const own = values.find(value => value.enabled !== false && value.name.trim() === name);
  const isHeld = origin === 'request' && own && held[valueField(own.id)] !== undefined;
  if (isHeld || holdsLiteralValue({ name, value: variable.value }, secretNamesOf(environment))) {
    return said(origin, 'A credential, not shown');
  }
  if (variable.value === '') return said(origin, 'Empty');
  return { origin, text: variable.value, isValue: true };
}

export interface FoundReference {
  name: string;
  /** From the start of the text, in pixels. */
  left: number;
  width: number;
}

/** The `{{variable}}` of a text on one line that is `x` pixels from its start. */
export function referenceAt(
  text: string,
  x: number,
  widthOf: (text: string) => number
): FoundReference | undefined {
  for (const match of text.matchAll(VARIABLE_REFERENCE)) {
    const left = widthOf(text.slice(0, match.index));
    const width = widthOf(text.slice(0, match.index + match[0].length)) - left;
    if (x >= left && x < left + width) return { name: match[1].trim(), left, width };
  }
  return undefined;
}
