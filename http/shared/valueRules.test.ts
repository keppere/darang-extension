import { expect, it } from 'vitest';
import { holdsLiteralValue, valueProblems } from './valueRules';

const environment = { secrets: [{ name: 'key' }] };
const field = (name: string, value: string, enabled?: boolean) => ({
  id: name,
  name,
  value,
  enabled
});

it.each([
  ['key', 'abc', true],
  [' key ', 'x{{other}}', true],
  ['key', '{{other}}', false],
  ['key', '', false],
  ['password', 'hunter2', true],
  ['token', 'Bearer {{other}}', false],
  ['token', 'Bearer ', true],
  ['token', 'Bearer abc{{other}}', true],
  ['token', 'Bearer abc {{other}}', true],
  ['token', 'correct {{other}}', true],
  ['limit', '20', false],
  ['baseUrl', 'https://b.test', false]
])('%s = %s holds a credential: %s', (name, value, expected) => {
  expect(holdsLiteralValue({ name, value }, new Set(['key']))).toBe(expected);
});

it.each(['', '   '])('refuses %j under the name of a secret, which would stand for it', value => {
  expect(valueProblems([field(' key ', value), field('limit', value)], environment)).toEqual([
    { kind: 'empty-credential', name: 'key', fieldId: ' key ', place: 'environment' }
  ]);
  expect(valueProblems([field('key', value, false)], environment)).toEqual([]);
});

it('names each field that is wrong, and leaves out what is switched off', () => {
  const values = [field('key', 'abc'), field('password', 'hunter2', false), field('limit', '1')];
  expect(valueProblems(values, environment)).toEqual([
    { kind: 'literal-credential', name: 'key', fieldId: 'key', place: 'environment' }
  ]);
});
