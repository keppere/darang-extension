import { expect, it, vi } from 'vitest';
import { CapturedValues } from './capturedValues';

it('keeps the values of each environment apart, and lists them without the values', () => {
  const onChange = vi.fn();
  const captured = new CapturedValues(onChange);
  captured.keep('a', [{ name: 'token', value: 'token-one' }], 'Log in');
  captured.keep('b', [{ name: 'token', value: 'token-two' }]);
  expect(JSON.stringify(captured.list('a'))).not.toContain('one');
  expect(captured.reveal('a', 'token')).toBe('token-one');
  captured.remove('a', 'token');
  expect(captured.reveal('a', 'token')).toBeUndefined();
  expect(captured.secretsOf('b')).toEqual([{ name: 'token', value: 'token-two' }]);
  captured.clear();
  expect(captured.list('b')).toEqual([]);
  expect(onChange).toHaveBeenCalledTimes(4);
});

it('refuses what is too much together, and still replaces a value', () => {
  const captured = new CapturedValues(() => {});
  const large = (name: string) => ({ name, value: 'x'.repeat(4096) });
  const names = Array.from({ length: 9 }, (_, index) => `v${index}`);
  expect(captured.keep('a', names.map(large))).toEqual(['v8']);
  expect(captured.keep('a', [{ name: 'v0', value: 'short' }])).toEqual([]);
  expect(captured.keep('a', [{ name: 'v8', value: 'fits now' }])).toEqual([]);
});

it('keeps nothing for an environment that was deleted while a reply was on its way', () => {
  const captured = new CapturedValues(() => {});
  captured.keep('a', [{ name: 'token', value: 'token-one' }]);
  captured.drop('a');
  expect(captured.keep('a', [{ name: 'token', value: 'token-two' }])).toEqual([]);
  expect(captured.list('a')).toEqual([]);
});
