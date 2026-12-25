import { describe, expect, it } from 'vitest';
import { ROW_CHARS, rowsOf } from './bodyRows';

const texts = (text: string): string[] => rowsOf(text, false).map(row => row.text);

describe('rowsOf', () => {
  it('gives a row for each line, whatever ends it', () => {
    expect(texts('a\r\nb\n\nc')).toEqual(['a', 'b', '', 'c']);
    expect(texts('a\n')).toEqual(['a']);
    expect(texts('')).toEqual([]);
  });

  it('goes on with a long line in the next row', () => {
    const rows = rowsOf(`${'x'.repeat(ROW_CHARS * 2 + 1)}\nend`, false);
    expect(rows.map(({ text, isContinued }) => [text.length, isContinued])).toEqual([
      [ROW_CHARS, false],
      [ROW_CHARS, true],
      [1, true],
      [3, false]
    ]);
    expect(texts('x'.repeat(ROW_CHARS))).toHaveLength(1);
    expect(rowsOf('rest\nnext', true).map(row => row.isContinued)).toEqual([true, false]);
  });

  it('does not cut a character in two', () => {
    const text = `${'x'.repeat(ROW_CHARS - 1)}🔑y`;
    expect(texts(text)).toEqual(['x'.repeat(ROW_CHARS - 1), '🔑y']);
  });
});
