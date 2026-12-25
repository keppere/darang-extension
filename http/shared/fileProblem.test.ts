import { expect, it } from 'vitest';
import { writeProblemText } from './fileProblem';

const systemError = (code: string, words: string) =>
  Object.assign(new Error(`${code}: ${words}, open '/a/b.yaml.17ce242d.part'`), { code });

it.each([
  ['EACCES', 'You have no permission to write there.'],
  ['EPERM', 'You have no permission to write there.'],
  ['ENOENT', 'The folder it goes into is not there.'],
  ['ENOSPC', 'The disk is full.'],
  ['EROFS', 'The disk is read-only.'],
  ['EIO', 'The system says: some words.']
])('says %s in words, without the unfinished file', (code, words) => {
  const err = systemError(code, 'some words');
  expect(writeProblemText(err)).toBe(words);
  // From another process, only the message arrives.
  expect(writeProblemText(new Error(err.message))).toBe(words);
});

it('leaves a sentence as it is', () => {
  expect(writeProblemText(new Error('The report is gone.'))).toBe('The report is gone.');
});
