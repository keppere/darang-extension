import { expect, it } from 'vitest';
import { contentKindOf } from './contentKind';

it.each([
  ['UTF-16LE', 'utf-16le'],
  ['ucs-2', 'utf-16le'],
  ['unicodefffe', 'utf-16be'],
  ['latin1', 'windows-1252'],
  ['nonsense', 'utf-8']
])('gives the charset %s its one name', (label, charset) => {
  expect(contentKindOf(`text/plain; charset=${label}`, new Uint8Array()).charset).toBe(charset);
});
