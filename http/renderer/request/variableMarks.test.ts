import { expect, it } from 'vitest';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { markVariables, variableHints, variablesTitle } from './variableMarks';

const environment = {
  name: 'Staging',
  baseUrl: 'https://s.test/',
  variables: [{ id: '1', name: 'user', value: '7' }],
  secrets: [{ id: '2', name: 'token' }]
} as HttpEnvironmentSummary;
const hints = variableHints(environment, [{ id: '3', name: 'user', value: 'of the collection' }]);

it('says what a variable stands for, and never what a secret holds', () => {
  expect(hints('baseUrl')).toBe('https://s.test');
  expect(hints('user')).toBe('7');
  expect(hints('token')).toBe('A secret of Staging');
  expect(hints('$uuid')).toMatch(/^A new value/);
  expect(hints('nothing')).toBeUndefined();
  expect(variableHints(undefined, [{ id: '3', name: 'user', value: 'x' }])('user')).toBe('x');
});

it('marks the variables of a text, and those without a value', () => {
  expect(markVariables('{"a": "{{user}}", "b": {{ gone }}}', hints)).toEqual([
    { start: 7, end: 15, isMissing: false, hint: '7' },
    { start: 23, end: 33, isMissing: true, hint: 'This variable has no value.' }
  ]);
  expect(variablesTitle('{{baseUrl}}/{{user}}/{{user}}', hints)).toBe(
    '{{baseUrl}}: https://s.test\n{{user}}: 7'
  );
  expect(variablesTitle('/plain', hints)).toBeUndefined();
});
