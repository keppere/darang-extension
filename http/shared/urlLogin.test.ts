import { expect, it } from 'vitest';
import { isLoginBeingTyped } from './credentialFields';

it.each([
  ['https://user:pa', true],
  ['https://user:pass', true],
  ['https://user:{{password}}', false],
  ['https://host:8080', false],
  ['https://host:', false],
  ['https://host:8080/a:b', false],
  ['{{baseUrl}}/a:b', false],
  ['https://user:pass@host', false]
])('knows a password that is being typed in %s: %s', (url, expected) => {
  expect(isLoginBeingTyped(url)).toBe(expected);
});
