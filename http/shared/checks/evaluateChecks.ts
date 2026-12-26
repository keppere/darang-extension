import type { ReplyCheck } from '../collection.types';
import { isCredentialHeader } from '../headers';
import type { JsonValue } from '../jsonPath';
import { maskMarked, SECRET_MASK } from '../markedText';
import type { HttpCheckResult } from '../send.types';
import { checkDemand, checkSubject } from './checkTexts';
import { compareDecimals, isDecimal } from './decimal';
import type { PreparedCheck } from './prepareChecks';
import { findIn, findOne, pathProblem, type ReplyJson } from './replyJson';
import { isInRange, readStatusList, readStatusRange } from './statusRange';

/** A reply as it came, its secrets included. */
export interface CheckedReply {
  status: number;
  timeMs: number;
  headers: readonly (readonly [name: string, value: string])[];
  json: ReplyJson;
}

export type PatternResult = { isMatch: boolean } | { problem: string };

export interface CheckTools {
  /** Masks the secrets in a text. */
  hide(text: string): string;
  /** Tries a regular expression. It comes from the collection, so this has to stop one that would never end. */
  matches(pattern: string, text: string): PatternResult;
}

/** What a check found: whether it is as expected, and how to show it. */
interface Finding {
  isPassed: boolean;
  /** Not masked yet. */
  actual?: string;
  /** The value `actual` tells something about, when it is not the value itself. */
  about?: string;
  /** Said instead, when there was nothing to compare. */
  problem?: string;
}

const MAX_SHOWN = 300;
/** Masking looks through all of a value, so that no secret is cut in two. */
const MAX_MASKED = 100_000;

const shorten = (text: string): string =>
  text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text;

const problem = (text: string): Finding => ({ isPassed: false, problem: text });
const notNumber = (expected: string): Finding =>
  problem(expected.trim() === '' ? 'Enter what to expect.' : 'What is expected is not a number.');

/** Text for text: `200` and `"200"` are alike here, and a check of the type tells them apart. */
function isSameValue(value: JsonValue, expected: string): boolean {
  if (value.text === undefined) return false;
  if (value.type === 'string') return value.text === expected;
  if (value.type === 'number') return compareDecimals(value.text, expected) === 0;
  return value.text === expected.trim();
}

function checkStatus(
  { operator }: Extract<ReplyCheck, { kind: 'status' }>,
  expected: string,
  status: number
): Finding {
  const actual = String(status);
  if (operator === 'one-of') {
    const ranges = readStatusList(expected);
    return ranges
      ? { isPassed: ranges.some(range => isInRange(status, range)), actual }
      : problem('What is expected is not a list of statuses, such as 200, 201.');
  }
  const range = readStatusRange(expected);
  if (!range || (operator === 'equals' && range[0] !== range[1])) {
    return problem(
      operator === 'equals'
        ? 'What is expected is not a status, such as 200.'
        : 'What is expected is not a range, such as 2xx or 200-299.'
    );
  }
  return { isPassed: isInRange(status, range), actual };
}

function checkHeader(
  { name, operator }: Extract<ReplyCheck, { kind: 'header' }>,
  expected: string,
  { headers }: CheckedReply,
  { matches }: CheckTools
): Finding {
  const wanted = name.trim().toLowerCase();
  if (wanted === '') return problem('No header name was entered.');
  const values = headers.filter(([own]) => own.toLowerCase() === wanted).map(([, value]) => value);
  if (values.length === 0) return problem('The reply has no such header.');
  let failure: string | undefined;
  const test = (value: string): boolean => {
    switch (operator) {
      case 'exists':
        return true;
      case 'equals':
        return value === expected;
      case 'contains':
        return value.includes(expected);
      case 'matches': {
        const result = matches(expected, value);
        if ('isMatch' in result) return result.isMatch;
        failure = result.problem;
        return false;
      }
      default:
        return operator satisfies never;
    }
  };
  const isHidden = isCredentialHeader(wanted);
  const shown = values.join(', ');
  // Any of several: a server sends a header again rather than one long list.
  const isPassed = values.some(test);
  if (!isPassed && failure !== undefined) return problem(failure);
  return {
    isPassed,
    actual: isHidden && shown !== '' ? SECRET_MASK : shown
  };
}

function checkContains(value: JsonValue, expected: string): Finding {
  const actual = value.written;
  if (value.items) {
    try {
      for (const item of value.items) {
        if (isSameValue(item, expected)) return { isPassed: true, actual };
      }
    } catch (err) {
      // The items are looked up one by one, and there is a limit to that too.
      return problem(pathProblem(err));
    }
    return { isPassed: false, actual };
  }
  return value.type === 'string'
    ? { isPassed: (value.text ?? '').includes(expected), actual }
    : { isPassed: false, problem: 'Only a text or a list can contain something.' };
}

function countCharacters(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

function checkLength(value: JsonValue, expected: string): Finding {
  if (!/^\s*\d{1,15}\s*$/.test(expected)) return problem('What is expected is not a length.');
  const length =
    value.items?.count ?? (value.type === 'string' ? countCharacters(value.text ?? '') : undefined);
  if (length === undefined) return problem('Only a text or a list has a length.');
  return {
    isPassed: length === Number(expected),
    actual: String(length),
    about: value.type === 'string' ? value.written : undefined
  };
}

function checkBody(
  { path, operator }: Extract<ReplyCheck, { kind: 'body' }>,
  expected: string,
  json: ReplyJson
): Finding {
  if (operator === 'exists') {
    const found = findIn(json, path);
    if (!found.ok) return problem(found.problem);
    return found.values.length > 0 ? { isPassed: true } : problem('The path finds nothing.');
  }
  const found = findOne(json, path);
  if (!found.ok) return problem(found.problem);
  const { value } = found;
  const actual = value.written;
  switch (operator) {
    case 'equals':
    case 'not-equals':
      if (value.text === undefined) {
        return problem(
          `The path leads to ${value.type === 'array' ? 'a list' : 'an object'}. Compare a value in it.`
        );
      }
      return { isPassed: isSameValue(value, expected) === (operator === 'equals'), actual };
    case 'contains':
      return checkContains(value, expected);
    case 'greater':
    case 'less': {
      if (!isDecimal(expected)) return notNumber(expected);
      if (value.type !== 'number')
        return { isPassed: false, problem: 'The value is not a number.' };
      const order = compareDecimals(actual, expected);
      if (order === undefined) return problem('The number is too long to compare.');
      return { isPassed: operator === 'greater' ? order > 0 : order < 0, actual };
    }
    case 'type':
      return { isPassed: value.type === expected.trim(), actual: value.type };
    case 'length':
      return checkLength(value, expected);
    default:
      return operator satisfies never;
  }
}

function look(
  check: ReplyCheck,
  expected: string,
  reply: CheckedReply,
  tools: CheckTools
): Finding {
  switch (check.kind) {
    case 'status':
      return checkStatus(check, expected, reply.status);
    case 'time': {
      if (!isDecimal(expected)) return notNumber(expected);
      const isPassed = reply.timeMs < Number(expected);
      return { isPassed, actual: `${Math.round(reply.timeMs)} ms` };
    }
    case 'header':
      return checkHeader(check, expected, reply, tools);
    case 'body':
      return checkBody(check, expected, reply.json);
    default:
      return check satisfies never;
  }
}

/**
 * Looks at a reply as it came, and answers with what may be shown: no result holds a secret, nor how long one is. A
 * check that cannot be looked at has not passed.
 */
export function evaluateChecks(
  checks: readonly PreparedCheck[],
  reply: CheckedReply,
  tools: CheckTools
): HttpCheckResult[] {
  return checks.map((prepared): HttpCheckResult => {
    const { id, check } = prepared;
    const subject = check ? checkSubject(check) : 'Check';
    if ('problem' in prepared) {
      const demand = check && checkDemand(check, shorten(check.expected));
      return { id, subject, demand, isPassed: false, problem: prepared.problem };
    }
    const show = (text: string): string =>
      text.length > MAX_MASKED ? 'a value too long to show' : shorten(tools.hide(text));
    const demand = checkDemand(prepared.check, show(maskMarked(prepared.expected)));
    const { isPassed, actual, about, problem } = look(
      prepared.check,
      prepared.expected.text,
      reply,
      tools
    );
    const hidesLength = about !== undefined && tools.hide(about) !== about;
    return {
      id,
      subject,
      demand,
      isPassed,
      actual: hidesLength ? SECRET_MASK : actual && show(actual),
      problem
    };
  });
}
