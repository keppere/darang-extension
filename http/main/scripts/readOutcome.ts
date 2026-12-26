import { isRecord } from '@shared/utils/guards';
import {
  SCRIPT_LOG_LEVELS,
  type ScriptCheck,
  type ScriptFailure,
  type ScriptInput,
  type ScriptLog,
  type ScriptOutcome,
  type ScriptRequestChanges,
  type ScriptVariableChange
} from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import {
  bodyProblem,
  headerNameProblem,
  headerValueProblem,
  methodProblem,
  urlProblem,
  variableNameProblem,
  variableValueProblem
} from '@ext/http/shared/scripts/scriptRules';

type Problem = (text: string) => string | undefined;

class UnexpectedOutcome extends Error {}

function expect(isExpected: boolean, what: string): asserts isExpected {
  if (!isExpected) throw new UnexpectedOutcome(what);
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  expect(isRecord(value), 'not an object');
  expect(
    Object.keys(value).every(key => keys.includes(key)),
    'an unknown field'
  );
  return value;
}

function text(value: unknown, limit: number): string {
  expect(typeof value === 'string' && value.length <= limit, 'a text');
  return value;
}

function valid(value: unknown, problem: Problem): string {
  expect(typeof value === 'string' && problem(value) === undefined, 'a value');
  return value;
}

function list<T>(value: unknown, limit: number, read: (entry: unknown) => T): T[] {
  expect(Array.isArray(value) && value.length <= limit, 'a list');
  return Array.from(value, read);
}

function changesByName(
  value: unknown,
  limit: number,
  { name, value: valueProblem }: { name: Problem; value: Problem },
  keyOf: (name: string) => string
): ScriptVariableChange[] {
  const changes = list(value, limit, (entry): ScriptVariableChange => {
    const change = record(entry, ['kind', 'name', 'value']);
    if (change.kind === 'set') {
      return {
        kind: 'set',
        name: valid(change.name, name),
        value: valid(change.value, valueProblem)
      };
    }
    expect(change.kind === 'remove' && change.value === undefined, 'a kind of change');
    return { kind: 'remove', name: valid(change.name, name) };
  });
  expect(new Set(changes.map(change => keyOf(change.name))).size === changes.length, 'a name');
  return changes;
}

function requestChanges(value: unknown): ScriptRequestChanges {
  const { method, url, headers, body } = record(value, ['method', 'url', 'headers', 'body']);
  const changes: ScriptRequestChanges = {
    headers: changesByName(
      headers,
      SCRIPT_LIMITS.headerChanges,
      { name: headerNameProblem, value: headerValueProblem },
      name => name.toLowerCase()
    )
  };
  if (method !== undefined) changes.method = valid(method, methodProblem);
  if (url !== undefined) changes.url = valid(url, urlProblem);
  if (body !== undefined) {
    const { kind, text: newText } = record(body, ['kind', 'text']);
    if (kind === 'text') {
      changes.body = { kind, text: valid(newText, bodyProblem) };
    } else {
      expect(kind === 'none' && newText === undefined, 'a kind of body');
      changes.body = { kind };
    }
  }
  return changes;
}

function readCheck(value: unknown): ScriptCheck {
  const { name, passed, message } = record(value, ['name', 'passed', 'message']);
  expect(typeof passed === 'boolean', 'a result');
  return {
    name: text(name, SCRIPT_LIMITS.checkName),
    passed,
    message: text(message, SCRIPT_LIMITS.checkMessage)
  };
}

function readLogs(value: unknown): ScriptLog[] {
  const logs = list(value, SCRIPT_LIMITS.logs, (entry): ScriptLog => {
    const log = record(entry, ['level', 'text']);
    const level = SCRIPT_LOG_LEVELS.find(known => known === log.level);
    expect(level !== undefined, 'a level');
    return { level, text: text(log.text, SCRIPT_LIMITS.logText) };
  });
  const length = logs.reduce((sum, log) => sum + log.text.length, 0);
  // One more entry, for the sentence that says that there was more.
  expect(length <= SCRIPT_LIMITS.allLogText + SCRIPT_LIMITS.logText, 'a log');
  return logs;
}

function read(value: unknown, { phase, secretNames }: ScriptInput): ScriptOutcome {
  const outcome = record(value, [
    'status',
    'message',
    'line',
    'variables',
    'request',
    'checks',
    'logs'
  ]);
  const { status, message, line } = outcome;
  const checks = list(outcome.checks, phase === 'after' ? SCRIPT_LIMITS.checks : 0, readCheck);
  const logs = readLogs(outcome.logs);
  if (status === 'failed') {
    expect(outcome.variables === undefined && outcome.request === undefined, 'a change');
    const failure: ScriptFailure = {
      status,
      message: text(message, SCRIPT_LIMITS.failureMessage),
      checks,
      logs
    };
    if (line === undefined) return failure;
    expect(
      typeof line === 'number' && Number.isInteger(line) && line >= 1 && line <= SCRIPT_LIMITS.code,
      'a line'
    );
    return { ...failure, line };
  }
  expect(status === 'ok' && message === undefined && line === undefined, 'a status');
  const variables = changesByName(
    outcome.variables,
    SCRIPT_LIMITS.variableChanges,
    { name: variableNameProblem, value: variableValueProblem },
    name => name
  );
  expect(!variables.some(({ name }) => secretNames.includes(name)), 'a secret');
  const request = requestChanges(outcome.request);
  expect(
    phase === 'before' || (Object.keys(request).length === 1 && request.headers.length === 0),
    'a change'
  );
  return { status, variables, request, checks, logs };
}

/**
 * What the process says a script did, taken apart and put together again: a script that broke out of its interpreter
 * could say anything. `undefined` when any of it is not what our own code in that process would have sent.
 */
export function readScriptOutcome(value: unknown, input: ScriptInput): ScriptOutcome | undefined {
  try {
    return read(value, input);
  } catch (err) {
    if (err instanceof UnexpectedOutcome) return undefined;
    throw err;
  }
}
