import { describe, expect, it } from 'vitest';
import type { BodyPage } from '@ext/http/shared/bodyRows';
import { EMPTY_INDEX, extendIndex, pagesOfRows, rowOfPage } from './bodyIndex';

const page = (start: number, rows: number, lines: number): BodyPage => ({
  start,
  end: start + 10,
  rows,
  lines,
  isContinued: lines < rows
});

describe('the index of a body', () => {
  const first = extendIndex(EMPTY_INDEX, {
    pages: [page(0, 3, 3), page(10, 2, 1)],
    longestRow: 80,
    next: 20
  });
  const whole = extendIndex(first, { pages: [page(20, 4, 4)], longestRow: 30 });

  it('counts rows and lines on over its steps', () => {
    expect(first.isComplete).toBe(false);
    expect(whole).toMatchObject({ rows: 9, lines: 8, longestRow: 80, isComplete: true });
    expect(whole.pages[2]).toMatchObject({ firstRow: 5, linesBefore: 4 });
  });

  it('finds pages by row, and rows by page', () => {
    const starts = (from: number, to: number) => pagesOfRows(whole, from, to).map(p => p.start);
    expect(starts(0, 2)).toEqual([0]);
    expect(starts(2, 5)).toEqual([0, 10, 20]);
    expect(starts(8, 50)).toEqual([20]);
    expect(pagesOfRows(EMPTY_INDEX, 0, 10)).toEqual([]);
    expect(rowOfPage(whole, 20, 2)).toBe(7);
    expect(rowOfPage(first, 20, 2)).toBeUndefined();
  });
});
