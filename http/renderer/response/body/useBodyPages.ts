import { useEffect, useEffectEvent, useState } from 'react';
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

/** The rows of the pages in view, by where each page starts. The ones not looked at for longest are let go of. */
export function useBodyPages(
  bodyId: string,
  shown: readonly IndexedPage[]
): { pages: LoadedPages; error?: string } {
  const [pages, setPages] = useState<LoadedPages>(new Map());
  const [error, setError] = useState<string>();
  const load = useEffectEvent(() => {
    for (const { start, end, isContinued } of shown) {
      if (pages.has(start)) continue;
      httpApi.readBody(bodyId, start, end - start).then(
        ({ text }) =>
          setPages(current => {
            const kept = [...current].filter(([other]) => other !== start).slice(1 - MAX_PAGES);
            return new Map([...kept, [start, numbered(rowsOf(text, isContinued))]]);
          }),
        (err: unknown) => setError(errorMessage(err))
      );
    }
  });
  const shownStarts = shown.map(({ start }) => start).join();
  useEffect(() => load(), [bodyId, shownStarts]);
  return { pages, error };
}
