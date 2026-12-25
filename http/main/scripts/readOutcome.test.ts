import { describe, expect, it } from 'vitest';
import type { ScriptInput } from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { readScriptOutcome } from './readOutcome';

const common = {
  code: '',
  request: { method: 'GET', url: 'https://a.test', headers: [] },
  variables: [],
  secretNames: ['token']
};
const beforeInput: ScriptInput = { ...common, phase: 'before' };
const afterInput: ScriptInput = {
  ...common,
  phase: 'after',
  reply: { status: 200, statusText: '', headers: [], body: { text: '' }, timeMs: 1 }
};
const ok = { status: 'ok', variables: [], request: { headers: [] }, checks: [], logs: [] };
const failed = { status: 'failed', message: 'x', checks: [], logs: [] };
const set = (name: string, value: unknown) => ({ kind: 'set', name, value });
const many = (count: number, entry: (index: number) => unknown) =>
  Array.from({ length: count }, (_, index) => entry(index));

describe('readScriptOutcome', () => {
  it.each([
    [beforeInput, ok],
    [beforeInput, { ...failed, line: 3 }],
    [afterInput, { ...failed, checks: [{ name: 'a', passed: false, message: 'b' }] }],
    [
      beforeInput,
      {
        ...ok,
        variables: [set('a', '1'), { kind: 'remove', name: 'b' }],
        request: {
          method: 'PUT',
          url: 'https://b.test',
          headers: [set('X-A', '1'), { kind: 'remove', name: 'X-B' }],
          body: { kind: 'text', text: 'c' }
        },
        logs: [{ level: 'warn', text: 'd' }]
      }
    ],
    [beforeInput, { ...ok, request: { headers: [], body: { kind: 'none' } } }]
  ])('passes on what our own code sends (%#)', (input, outcome) => {
    expect(readScriptOutcome(outcome, input)).toEqual(outcome);
  });

  it.each([
    ['nothing', undefined],
    ['a list', []],
    ['another status', { ...ok, status: 'great' }],
    ['a field more', { ...ok, path: '/etc' }],
    ['a field more, inside', { ...ok, request: { headers: [], proxy: 'x' } }],
    ['a field less', { ...ok, logs: undefined }],
    ['changes of a failed script', { ...failed, variables: [] }],
    ['a message of a good one', { ...ok, message: 'x' }],
    ['a line that is none', { ...failed, line: 1.5 }],
    ['a line that is text', { ...failed, line: '1' }],
    ['a long message', { ...failed, message: 'x'.repeat(SCRIPT_LIMITS.failureMessage + 1) }],
    ['a value that is no text', { ...ok, variables: [set('a', 1)] }],
    ['a value that is an object', { ...ok, variables: [set('a', { toString: 'x' })] }],
    ['a value that is long', { ...ok, variables: [set('a', 'x'.repeat(4097))] }],
    ['a secret', { ...ok, variables: [set('token', 'x')] }],
    ['the base URL', { ...ok, variables: [set('baseUrl', 'x')] }],
    ['a name twice', { ...ok, variables: [set('a', '1'), set('a', '2')] }],
    ['a removed value with one', { ...ok, variables: [{ kind: 'remove', name: 'a', value: 'x' }] }],
    ['too many variables', { ...ok, variables: many(201, index => set(`v${index}`, '')) }],
    ['a list with holes', { ...ok, variables: new Array(3) }],
    ['a header twice', { ...ok, request: { headers: [set('A', '1'), set('a', '2')] } }],
    ['a header of the engine', { ...ok, request: { headers: [set('Host', 'x')] } }],
    ['a split header', { ...ok, request: { headers: [set('A', 'x\r\nB: y')] } }],
    ['a split URL', { ...ok, request: { headers: [], url: 'https://a.test\r\n' } }],
    ['a method of two words', { ...ok, request: { headers: [], method: 'GET /' } }],
    [
      'a huge body',
      {
        ...ok,
        request: { headers: [], body: { kind: 'text', text: 'x'.repeat(SCRIPT_LIMITS.body + 1) } }
      }
    ],
    [
      'a body that is a file',
      { ...ok, request: { headers: [], body: { kind: 'file', text: '/etc' } } }
    ],
    ['checks before a reply', { ...ok, checks: [{ name: 'a', passed: true, message: '' }] }],
    ['an unknown level', { ...ok, logs: [{ level: 'debug', text: '' }] }],
    ['too many logs', { ...ok, logs: many(1001, () => ({ level: 'log', text: '' })) }],
    [
      'logs that are too long',
      { ...ok, logs: many(40, () => ({ level: 'log', text: 'x'.repeat(10_000) })) }
    ]
  ])('refuses %s', (_, outcome) => {
    expect(readScriptOutcome(outcome, beforeInput)).toBeUndefined();
  });

  it('refuses a changed request after a reply', () => {
    expect(readScriptOutcome(ok, afterInput)).toEqual(ok);
    for (const request of [{ headers: [set('A', '1')] }, { headers: [], method: 'PUT' }]) {
      expect(readScriptOutcome({ ...ok, request }, afterInput)).toBeUndefined();
    }
  });
});
