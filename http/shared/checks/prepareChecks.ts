import type {
  DatabaseCheck,
  HttpCapture,
  HttpCheck,
  HttpVariable,
  KnownCapture,
  ReplyCheck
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
  | { id: string; check: ReplyCheck; expected: MarkedText }
  /** It cannot be looked at, and so did not pass. */
  | { id: string; check?: ReplyCheck; problem: string };

export type PreparedCapture = { id: string; variable: string } & (
  { source: KnownCapture } | { problem: string }
);

const UNKNOWN = 'This version of Darang does not know this kind of check.';

const isOn = (check: HttpCheck): boolean => check.kind === 'unsupported' || check.enabled !== false;

const isOfReply = (check: HttpCheck): check is Exclude<HttpCheck, DatabaseCheck> =>
  check.kind !== 'database';

/** The checks that are on and ask a database. They are made after the others, by whoever may ask one. */
export const databaseChecksOf = (checks: readonly HttpCheck[]): DatabaseCheck[] =>
  checks.filter(isOn).filter(check => !isOfReply(check));

/** What an expected value stands for, or why it stands for nothing. */
export function fillExpected(
  expected: string,
  scope: VariableScope
): { value: MarkedText } | { problem: string } {
  const filled = fillText(expected, scope);
  if (!filled.ok) return { problem: fillProblemText(filled.problems[0]) };
  if (filled.value.text.length > MAX_EXPECTED_LENGTH) {
    return { problem: 'The expected value is too long.' };
  }
  return { value: filled.value };
}

/**
 * Fills in what the checks of a reply that are on expect. A value that cannot be filled in does not stop the request: its check
 * says so and fails.
 */
export function prepareChecks(checks: readonly HttpCheck[], scope: VariableScope): PreparedCheck[] {
  const enabled = checks.filter(isOn).filter(isOfReply);
  const prepared = enabled.slice(0, MAX_CHECKS).map((check): PreparedCheck => {
    const { id } = check;
    if (check.kind === 'unsupported') return { id, problem: UNKNOWN };
    if ('operator' in check && check.operator === 'exists') {
      return { id, check, expected: plainText('') };
    }
    const filled = fillExpected(check.expected, scope);
    if ('problem' in filled) return { id, check, problem: filled.problem };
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
  /** Of the request. */
  values?: readonly HttpVariable[];
}

/** Why a variable cannot take a captured value: a reply must not replace a secret, nor choose the server. */
export function captureProblem(
  variable: string,
  { environment, collectionVariables, values }: CapturePlace
): string | undefined {
  const name = variable.trim();
  if (name === '') return 'Enter a name for the variable.';
  if (name === 'baseUrl') return 'baseUrl always means the base URL of the environment.';
  if (!isReferenceable(name)) {
    return 'A name is at most 200 characters, holds no braces and does not start with $.';
  }
  if (!environment) return 'Choose an environment: captured values are kept with it.';
  if (environment.secrets.some(secret => secret.name.trim() === name)) {
    return `{{${name}}} is a secret of the environment, and nothing replaces it.`;
  }
  if (
    baseUrlNames({ environment, collection: { variables: collectionVariables }, values }).has(name)
  ) {
    return `The base URL uses {{${name}}}, and only you decide where requests go.`;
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
