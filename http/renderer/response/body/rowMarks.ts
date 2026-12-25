import type { BodyMatch, BodyRow } from '@ext/http/shared/bodyRows';
import type { RowMark } from './rowSegments';

/** The found texts of one page by row. One that is cut by the end of a row goes on in the next. */
export function rowMarks(
  rows: readonly BodyRow[],
  matches: readonly BodyMatch[],
  current: BodyMatch | undefined
): Map<number, RowMark[]> {
  const marks = new Map<number, RowMark[]>();
  for (const match of matches) {
    let { row, column: start, length } = match;
    while (length > 0 && row < rows.length) {
      const end = Math.min(start + length, rows[row].text.length);
      const mark = { start, end, isCurrent: match === current };
      marks.set(row, [...(marks.get(row) ?? []), mark]);
      length -= end - start;
      start = 0;
      row++;
    }
  }
  return marks;
}
