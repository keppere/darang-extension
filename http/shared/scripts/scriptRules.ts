import { isReferenceable } from '@ext/http/shared/environmentRules';
import { checkHeader } from '@ext/http/shared/headers';
import { plainText } from '@ext/http/shared/markedText';
import type { ScriptHeader, ScriptHeaderChange } from './script.types';
import { SCRIPT_LIMITS } from './scriptLimits';

// Why something a script made cannot be used, or `undefined`. The script's process asks, so that the script gets an
// error with a line, and main asks again, because that process may be under the script's control.

const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// eslint-disable-next-line no-control-regex -- control characters are what it looks for
const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/;
const LONE_SURROGATE = /\p{Surrogate}/u;

const encoder = new TextEncoder();
const count = (value: number) => value.toLocaleString('en');

export const methodProblem = (method: string): string | undefined =>
  method.length <= SCRIPT_LIMITS.method && METHOD.test(method)
    ? undefined
    : `A method is one word of at most ${SCRIPT_LIMITS.method} characters.`;

export function urlProblem(url: string): string | undefined {
  if (url.length > SCRIPT_LIMITS.url) {
    return `A URL has at most ${count(SCRIPT_LIMITS.url)} characters.`;
  }
  if (url.trim() === '') return 'The URL is empty.';
  return CONTROL_CHARACTER.test(url) || LONE_SURROGATE.test(url)
    ? 'The URL holds a character that cannot be sent.'
    : undefined;
}

export function headerNameProblem(name: string): string | undefined {
  if (name.length > SCRIPT_LIMITS.headerName) {
    return `The name of a header has at most ${SCRIPT_LIMITS.headerName} characters.`;
  }
  const checked = checkHeader({ name, value: plainText('') });
  if (checked.ok) return undefined;
  return checked.problems.some(problem => problem.kind === 'reserved-header')
    ? `The header ${name} is set by Darang, and a script cannot change it.`
    : 'This is not a name a header can have.';
}

export function headerValueProblem(value: string): string | undefined {
  if (value.length > SCRIPT_LIMITS.headerValue) {
    return `A header has at most ${count(SCRIPT_LIMITS.headerValue)} characters.`;
  }
  return checkHeader({ name: 'x', value: plainText(value) }).ok
    ? undefined
    : 'The value holds a character that a header cannot have.';
}

export const bodyProblem = (text: string): string | undefined =>
  text.length <= SCRIPT_LIMITS.body
    ? undefined
    : `A body set by a script has at most ${count(SCRIPT_LIMITS.body)} characters.`;

export function variableNameProblem(name: string): string | undefined {
  if (name === 'baseUrl') return 'baseUrl always means the base URL of the environment.';
  return isReferenceable(name) && name === name.trim()
    ? undefined
    : 'A name has 1 to 200 characters, no braces or outer spaces, and does not start with $.';
}

export const variableValueProblem = (value: string): string | undefined =>
  // No text has fewer bytes than characters, so a huge one is not encoded to find out.
  value.length <= SCRIPT_LIMITS.variableValueBytes &&
  encoder.encode(value).length <= SCRIPT_LIMITS.variableValueBytes
    ? undefined
    : `The value of a variable has at most ${count(SCRIPT_LIMITS.variableValueBytes)} bytes.`;

export const isSameHeader = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The headers after one change: a header that is set stays where the first of its name was. */
export function changeHeader(
  headers: readonly ScriptHeader[],
  change: ScriptHeaderChange
): ScriptHeader[] {
  const isOther = ({ name }: ScriptHeader) => !isSameHeader(name, change.name);
  if (change.kind === 'remove') return headers.filter(isOther);
  const { name, value } = change;
  const first = headers.findIndex(header => !isOther(header));
  if (first === -1) return [...headers, { name, value }];
  return headers.flatMap((header, index) =>
    index === first ? [{ name, value }] : isOther(header) ? [header] : []
  );
}
