/** A longer line goes on in the next row, so that one endless line costs no more to draw than many short ones. */
export const ROW_CHARS = 120;

/** One row of a body as it is drawn. */
export interface BodyRow {
  text: string;
  /** Goes on with the line of the row above it. */
  isContinued: boolean;
}

/** A stretch of a body that is read and drawn as one. Offsets are bytes. */
export interface BodyPage {
  start: number;
  end: number;
  rows: number;
  /** How many lines begin in it. */
  lines: number;
  /** It begins in the middle of a line. */
  isContinued: boolean;
}

/** Some of a body's pages, in order. */
export interface BodyIndexStep {
  pages: BodyPage[];
  /** Characters in the longest row of these. */
  longestRow: number;
  /** Where to go on. Absent at the end of the body. */
  next?: number;
}

/** A place where a searched text begins. It can go on in the rows after it. */
export interface BodyMatch {
  pageStart: number;
  /** Within the page. */
  row: number;
  column: number;
  length: number;
}

export interface BodySearchStep {
  matches: BodyMatch[];
  next?: number;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/**
 * Calls `visit` with the start and end of each row of a page's text. `isLineEnd` tells whether the line ends there. A
 * page cut right after a line break has no empty row after it.
 */
export function eachRow(
  text: string,
  visit: (start: number, end: number, isLineEnd: boolean) => void
): void {
  let position = 0;
  while (position < text.length) {
    const lineBreak = text.indexOf('\n', position);
    const lineEnd = lineBreak === -1 ? text.length : lineBreak;
    const shownEnd =
      lineBreak > position && text.charCodeAt(lineBreak - 1) === 13 ? lineEnd - 1 : lineEnd;
    while (shownEnd - position > ROW_CHARS) {
      let end = position + ROW_CHARS;
      if (isHighSurrogate(text.charCodeAt(end - 1))) end--;
      visit(position, end, false);
      position = end;
    }
    visit(position, shownEnd, lineBreak !== -1);
    position = lineBreak === -1 ? text.length : lineBreak + 1;
  }
}

export function rowsOf(text: string, isContinued: boolean): BodyRow[] {
  const rows: BodyRow[] = [];
  let isInLine = isContinued;
  eachRow(text, (start, end, isLineEnd) => {
    rows.push({ text: text.slice(start, end), isContinued: isInLine });
    isInLine = !isLineEnd;
  });
  return rows;
}
