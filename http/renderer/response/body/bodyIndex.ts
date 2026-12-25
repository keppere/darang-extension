import type { BodyIndexStep, BodyPage } from '@ext/http/shared/bodyRows';

export interface IndexedPage extends BodyPage {
  /** Of all rows of the body. */
  firstRow: number;
  /** Lines that begin before it. */
  linesBefore: number;
}

/** Where the rows of a body are, as far as it was read. */
export interface BodyIndex {
  pages: readonly IndexedPage[];
  rows: number;
  lines: number;
  longestRow: number;
  isComplete: boolean;
}

export const EMPTY_INDEX: BodyIndex = {
  pages: [],
  rows: 0,
  lines: 0,
  longestRow: 0,
  isComplete: false
};

export function extendIndex(index: BodyIndex, step: BodyIndexStep): BodyIndex {
  let { rows, lines } = index;
  const pages = [...index.pages];
  for (const page of step.pages) {
    pages.push({ ...page, firstRow: rows, linesBefore: lines });
    rows += page.rows;
    lines += page.lines;
  }
  return {
    pages,
    rows,
    lines,
    longestRow: Math.max(index.longestRow, step.longestRow),
    isComplete: step.next === undefined
  };
}

/** The place in a sorted list of the last entry that is not after `target`, or -1. */
function lastNotAfter<T>(entries: readonly T[], target: number, valueOf: (entry: T) => number) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (valueOf(entries[middle]) <= target) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The pages that hold rows `first` to `last`. */
export function pagesOfRows({ pages }: BodyIndex, first: number, last: number): IndexedPage[] {
  const from = Math.max(
    0,
    lastNotAfter(pages, first, page => page.firstRow)
  );
  return pages.slice(from, lastNotAfter(pages, last, page => page.firstRow) + 1);
}

/** The row of the whole body, from a row within the page at byte `pageStart`, once that page is known. */
export function rowOfPage(
  { pages }: BodyIndex,
  pageStart: number,
  row: number
): number | undefined {
  const page = pages[lastNotAfter(pages, pageStart, ({ start }) => start)];
  return page?.start === pageStart ? page.firstRow + row : undefined;
}
