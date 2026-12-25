import { expect, it } from 'vitest';
import { isLoginBeingTyped } from './credentialFields';

it.each([
  ['https://user:pa', true],
  ['https://user:pass', true],
  ['https://user:{{password}}', false],
  ['https://host:8080', false],
  ['https://host:', false],
  ['https://host:8080/a:b', false],
  ['https://user:passh.test/v1', true],
  ['http://[::1]:8080', false],
  ['http://[::1]:pa', true],
  ['https://{{a:b}}/x', false],
  ['{{baseUrl}}/a:b', false],
  ['https://user:pass@host', false]
])('knows a password that is being typed in %s: %s', (url, expected) => {
  expect(isLoginBeingTyped(url)).toBe(expected);
});
