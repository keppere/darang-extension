import { open, type FileHandle } from 'node:fs/promises';
import {
  eachRow,
  ROW_CHARS,
  type BodyIndexStep,
  type BodyMatch,
  type BodyPage,
  type BodySearchStep
} from '@ext/http/shared/bodyRows';
import { readBytes, readMasked, type TextFile } from './maskedPart';

const PAGE_BYTES = 64 * 1024;
/** One step ends after this, so that a cancel, another request or a newer search gets its turn. */
const STEP_MS = 100;
/** So does a search that found this many: the window would stall over a hundred thousand at once. */
const STEP_MATCHES = 1000;
const MAX_QUERY_LENGTH = 1000;
/** A character takes up to four bytes. */
const MAX_CHARACTER_BYTES = 4;

const unitOf = (charset: string): 1 | 2 => (charset.startsWith('utf-16') ? 2 : 1);

/** Whether the bytes at `index` are a line break, in an encoding whose units take one or two bytes. */
function isLineBreak(bytes: Buffer, index: number, charset: string): boolean {
  if (unitOf(charset) === 1) return bytes[index] === 10;
  const [low, high] = charset === 'utf-16be' ? [index + 1, index] : [index, index + 1];
  return bytes[low] === 10 && bytes[high] === 0;
}

/** A page ends after its last line break, or after a set length in a line that is longer. */
function pageLength(bytes: Buffer, charset: string): number {
  const unit = unitOf(charset);
  for (let index = bytes.length - unit; index >= 0; index -= unit) {
    if (isLineBreak(bytes, index, charset)) return index + unit;
  }
  return bytes.length;
}

interface ReadPage {
  start: number;
  end: number;
  text: string;
  endsLine: boolean;
}

/** The pages from `from`, where one begins. Where a page ends depends only on where it starts. */
async function* pagesFrom(
  file: FileHandle,
  body: TextFile,
  from: number
): AsyncGenerator<ReadPage> {
  let start = from;
  while (start < body.size) {
    const bytes = await readBytes(file, start, Math.min(start + PAGE_BYTES, body.size));
    if (bytes.length === 0) return;
    const isLast = start + bytes.length >= body.size;
    const length = isLast ? bytes.length : pageLength(bytes, body.charset);
    const { text } = await readMasked(file, body, start, length);
    const unit = unitOf(body.charset);
    const endsLine = length >= unit && isLineBreak(bytes, length - unit, body.charset);
    yield { start, end: start + length, text, endsLine };
    start += length;
  }
}

async function startsInLine(file: FileHandle, { charset }: TextFile, at: number): Promise<boolean> {
  const unit = unitOf(charset);
  if (at < unit) return false;
  return !isLineBreak(await readBytes(file, at - unit, at), 0, charset);
}

/** The next pages of a text, as many as one step finds. */
export async function indexPages(body: TextFile, from: number): Promise<BodyIndexStep> {
  const file = await open(body.path, 'r');
  try {
    const startedAt = performance.now();
    const pages: BodyPage[] = [];
    let longestRow = 0;
    let isContinued = await startsInLine(file, body, from);
    for await (const { start, end, text, endsLine } of pagesFrom(file, body, from)) {
      let rows = 0;
      let lines = isContinued ? 0 : 1;
      let isLineOver = false;
      eachRow(text, (rowStart, rowEnd, isLineEnd) => {
        if (isLineOver) lines++;
        isLineOver = isLineEnd;
        rows++;
        if (longestRow < ROW_CHARS) longestRow = Math.max(longestRow, rowEnd - rowStart);
      });
      if (rows === 0) lines = 0;
      pages.push({ start, end, rows, lines, isContinued });
      isContinued = !endsLine;
      if (end < body.size && performance.now() - startedAt > STEP_MS) {
        return { pages, longestRow, next: end };
      }
    }
    return { pages, longestRow };
  } finally {
    await file.close();
  }
}

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Where a page's rows start in its text. */
function rowStarts(text: string): number[] {
  const starts: number[] = [];
  eachRow(text, start => void starts.push(start));
  return starts;
}

/** The next places a text is found in, in capitals or not. It searches what is shown: masked, a secret is not found. */
export async function searchPages(
  body: TextFile,
  from: number,
  query: string
): Promise<BodySearchStep> {
  if (query === '' || query.length > MAX_QUERY_LENGTH) return { matches: [] };
  const expression = new RegExp(escapeRegExp(query), 'giu');
  const file = await open(body.path, 'r');
  try {
    const startedAt = performance.now();
    const matches: BodyMatch[] = [];
    for await (const { start, end, text, endsLine } of pagesFrom(file, body, from)) {
      // A long line can be cut in the middle of what is searched for.
      const reach = endsLine || end >= body.size ? 0 : query.length * MAX_CHARACTER_BYTES;
      const beyond = reach === 0 ? '' : (await readMasked(file, body, end, reach)).text;
      let starts: number[] | undefined;
      let row = 0;
      for (const match of (text + beyond).matchAll(expression)) {
        if (match.index >= text.length) break;
        starts ??= rowStarts(text);
        while (row + 1 < starts.length && starts[row + 1] <= match.index) row++;
        const column = match.index - starts[row];
        matches.push({ pageStart: start, row, column, length: match[0].length });
      }
      const isLong = matches.length >= STEP_MATCHES || performance.now() - startedAt > STEP_MS;
      if (end < body.size && isLong) return { matches, next: end };
    }
    return { matches };
  } finally {
    await file.close();
  }
}
