import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { rowsOf, type BodyRow } from '@ext/http/shared/bodyRows';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';
import type { IndexedPage } from './bodyIndex';

export interface LoadedRow extends BodyRow {
  /** Counted from the first line of its page. */
  line: number;
}

/** About 3 MB of text. */
const MAX_PAGES = 50;

type LoadedPages = ReadonlyMap<number, readonly LoadedRow[]>;

function numbered(rows: readonly BodyRow[]): LoadedRow[] {
  let line = 0;
  return rows.map(row => ({ ...row, line: row.isContinued ? line : ++line }));
}

/** Adds a page. To make room, the oldest go that are not in view. */
function withPage(
  pages: LoadedPages,
  start: number,
  rows: readonly LoadedRow[],
  inView: ReadonlySet<number>
): LoadedPages {
  const next = new Map(pages).set(start, rows);
  for (const other of pages.keys()) {
    if (next.size <= MAX_PAGES) break;
    if (!inView.has(other)) next.delete(other);
  }
  return next;
}

/** The rows of the pages in view, by where each page starts. For another body, mount anew. */
export function useBodyPages(
  bodyId: string,
  shown: readonly IndexedPage[]
): { pages: LoadedPages; error?: string } {
  const [pages, setPages] = useState<LoadedPages>(new Map());
  const [error, setError] = useState<string>();
  const onTheirWay = useRef(new Set<number>());
  const add = useEffectEvent((start: number, rows: readonly LoadedRow[]) => {
    const inView = new Set(shown.map(page => page.start));
    setPages(current => withPage(current, start, rows, inView));
  });
  const load = useEffectEvent(() => {
    for (const { start, end, isContinued } of shown) {
      if (pages.has(start) || onTheirWay.current.has(start)) continue;
      onTheirWay.current.add(start);
      httpApi
        .readBody(bodyId, start, end - start)
        .then(
          ({ text }) => add(start, numbered(rowsOf(text, isContinued))),
          (err: unknown) => setError(errorMessage(err))
        )
        .finally(() => onTheirWay.current.delete(start));
    }
  });
  const shownStarts = shown.map(({ start }) => start).join();
  useEffect(() => load(), [bodyId, shownStarts]);
  return { pages, error };
}
