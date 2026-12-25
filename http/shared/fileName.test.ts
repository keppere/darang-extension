import { expect, it } from 'vitest';
import { safeFileName } from './fileName';

it.each([
  ['report.json', 'report.json'],
  ['a b (1).tar.gz', 'a b (1).tar.gz'],
  ['../../etc/passwd', '_.._etc_passwd'],
  ['a\\b:c*.txt', 'a_b_c_.txt'],
  ['.bashrc', 'bashrc'],
  ['..', 'reply'],
  ['.', 'reply'],
  [' \r\n', 'reply'],
  ['', 'reply'],
  ['a\r\nb\0.txt', 'ab.txt'],
  ['invoice\u202Efdp.exe', 'invoicefdp.exe'],
  ['name. ', 'name']
])('makes %j the name %j', (suggested, name) => {
  expect(safeFileName(suggested, 'reply')).toBe(name);
});

it('shortens a long name and keeps what kind of file it is', () => {
  const name = safeFileName(`${'é'.repeat(500)}.json`, 'reply');
  expect(name).toMatch(/^é+\.json$/);
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
});
