import type {
  HttpCapture,
  HttpCheck,
  HttpVariable,
  KnownCapture,
  KnownCheck
} from '../collection.types';
import type { HttpEnvironment } from '../environment';
import { isReferenceable } from '../environmentRules';
import { fillProblemText } from '../fillProblemText';
import { plainText, type MarkedText } from '../markedText';
import { baseUrlNames, fillText, type VariableScope } from '../variables';

/** More than anyone reads. A document that holds more is someone's attempt to keep the engine busy. */
export const MAX_CHECKS = 100;
export const MAX_CAPTURES = 50;
const MAX_EXPECTED_LENGTH = 100_000;

/** A check with its expected value filled in, for whoever has the reply. */
export type PreparedCheck =
  | { id: string; check: KnownCheck; expected: MarkedText }
  /** It cannot be looked at, and so did not pass. */
  | { id: string; check?: KnownCheck; problem: string };

export type PreparedCapture = { id: string; variable: string } & (
  { source: KnownCapture } | { problem: string }
);

const UNKNOWN = 'This version of Darang does not know this kind of check.';

/**
 * Fills in what the checks that are on expect. A value that cannot be filled in does not stop the request: its check
 * says so and fails.
 */
export function prepareChecks(checks: readonly HttpCheck[], scope: VariableScope): PreparedCheck[] {
  const enabled = checks.filter(check => check.kind === 'unsupported' || check.enabled !== false);
  const prepared = enabled.slice(0, MAX_CHECKS).map((check): PreparedCheck => {
    const { id } = check;
    if (check.kind === 'unsupported') return { id, problem: UNKNOWN };
    if ('operator' in check && check.operator === 'exists') {
      return { id, check, expected: plainText('') };
    }
    const filled = fillText(check.expected, scope);
    if (!filled.ok) return { id, check, problem: fillProblemText(filled.problems[0]) };
    if (filled.value.text.length > MAX_EXPECTED_LENGTH) {
      return { id, check, problem: 'The expected value is too long.' };
    }
    return { id, check, expected: filled.value };
  });
  if (enabled.length > MAX_CHECKS) {
    const problem = `A request has ${MAX_CHECKS} checks at most. The other ${enabled.length - MAX_CHECKS} were not looked at.`;
    prepared.push({ id: 'too-many', problem });
  }
  return prepared;
}

/** The environment a value would be kept with, as main has it or as the window does. */
export interface CapturePlace {
  environment:
    | (Pick<HttpEnvironment, 'baseUrl' | 'variables'> & { secrets: readonly { name: string }[] })
    | undefined;
  collectionVariables: readonly HttpVariable[];
}

/** Why a variable cannot take a captured value: a reply must not replace a secret, nor choose the server. */
export function captureProblem(
  variable: string,
  { environment, collectionVariables }: CapturePlace
): string | undefined {
  const name = variable.trim();
  if (name === '') return 'Enter a name for the variable.';
  if (name === 'baseUrl') return 'baseUrl always means the base URL of the environment.';
  if (!isReferenceable(name)) {
    return 'A name is at most 200 characters, holds no braces and does not start with $.';
  }
  if (!environment) return 'Choose an environment: captured values are kept with it.';
  if (environment.secrets.some(secret => secret.name.trim() === name)) {
    return `{{${name}}} is a secret of the environment, and a reply cannot replace it.`;
  }
  if (baseUrlNames({ environment, collection: { variables: collectionVariables } }).has(name)) {
    return `The base URL uses {{${name}}}, and a reply cannot change where requests go.`;
  }
  return undefined;
}

export function prepareCaptures(
  captures: readonly HttpCapture[],
  place: CapturePlace
): PreparedCapture[] {
  return captures
    .filter(capture => capture.kind === 'unsupported' || capture.enabled !== false)
    .map((capture, index): PreparedCapture => {
      const { id } = capture;
      if (capture.kind === 'unsupported') {
        return { id, variable: '', problem: 'This version of Darang does not know this kind.' };
      }
      const variable = capture.variable.trim();
      const problem =
        index < MAX_CAPTURES
          ? captureProblem(variable, place)
          : `A request saves ${MAX_CAPTURES} values at most.`;
      return problem ? { id, variable, problem } : { id, variable, source: capture };
    })
    .slice(0, MAX_CAPTURES + 1);
}
