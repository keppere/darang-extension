import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { fileStem, freeFileName, nameKey } from './fileNames';

describe('names of files', () => {
  it.each([
    ['List users', 'List users'],
    ['a/b\\c:d*e?"<>|', 'a_b_c_d_e_____'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['com1', '_com1'],
    ['LPT³', '_LPT³'],
    ['console', 'console'],
    ['folder', '_folder'],
    ['Collection', '_Collection'],
    ['..', 'untitled'],
    ['.git', 'git'],
    ['git~1', 'git_1'],
    ['', 'untitled'],
    ['ends in dots...  ', 'ends in dots'],
    ['two\nlines\0', 'twolines'],
    ['e\u0301', 'é'],
    ['\ud800', '_'],
    ['日本 🚀', '日本 🚀']
  ])('writes %j as %j', (name, stem) => {
    expect(fileStem(name)).toBe(stem);
  });

  it('cuts a long name between characters, and leaves no space at its end', () => {
    expect(utf8ByteLength(fileStem('🚀'.repeat(500)))).toBe(80);
    expect(fileStem(`${'a'.repeat(79)} b`)).toBe('a'.repeat(79));
  });

  it('takes names for equal that some system does', () => {
    expect(nameKey('Users')).toBe(nameKey('uSERS'));
    expect(nameKey('e\u0301')).toBe(nameKey('É'));
    expect(nameKey('straße')).toBe(nameKey('STRASSE'));
    expect(nameKey('a')).not.toBe(nameKey('b'));
  });

  it('counts up to a free name', () => {
    const taken = new Set(['a.yaml', 'a-2.yaml']);
    expect(freeFileName('a', '.yaml', name => !taken.has(name))).toBe('a-3.yaml');
  });
});
