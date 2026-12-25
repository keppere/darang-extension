import { expect, it } from 'vitest';
import { bypassesProxy } from './proxy';

it.each([
  ['http://api.test/', 'api.test', true],
  ['http://API.test/', 'Api.Test', true],
  ['http://api.test/', 'test', false],
  ['http://notapi.test/', 'api.test', false],
  ['http://a.b.test/', '.b.test', true],
  ['http://b.test/', '*.b.test', true],
  ['http://ab.test/', '.b.test', false],
  ['http://api.test:8080/', 'api.test:8080', true],
  ['http://api.test/', 'api.test:80', true],
  ['https://api.test/', 'api.test:80', false],
  ['http://[::1]:3000/', '::1', true],
  ['http://[::1]:3000/', '[::1]:3000', true],
  ['http://[::1]:3000/', '[::1]:4000', false],
  ['http://127.0.0.1/', '127.0.0.1', true],
  ['http://anything.test/', '*', true],
  ['http://anything.test/', '  ', false],
  ['http://anything.test./', '.', false],
  ['http://anything.test./', '*.', false]
])('%s with "%s" in the list: %s', (url, entry, expected) => {
  expect(bypassesProxy(new URL(url), [entry])).toBe(expected);
});
