import { useEffect, useState } from 'react';
import type { BodyMatch } from '@ext/http/shared/bodyRows';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';

const TYPING_PAUSE_MS = 250;
/** More than anyone goes through one by one. */
export const MAX_MATCHES = 10_000;

export interface BodySearch {
  matches: readonly BodyMatch[];
  isRunning: boolean;
  /** There can be more than `matches`. */
  isCapped: boolean;
  error?: string;
}

const IDLE: BodySearch = { matches: [], isRunning: false, isCapped: false };

/** Searches the whole of a body, also what was never shown. Another text, or none, ends the search before it. */
export function useBodySearch(bodyId: string | undefined, query: string): BodySearch {
  const [found, setFound] = useState<BodySearch & { key: string }>();
  const key = JSON.stringify([bodyId, query]);
  useEffect(() => {
    if (bodyId === undefined || query === '') return;
    let isCurrent = true;
    const search = async () => {
      const matches: BodyMatch[] = [];
      let from: number | undefined = 0;
      while (from !== undefined && isCurrent) {
        const step = await httpApi.searchBody(bodyId, from, query);
        if (!isCurrent) return;
        for (const match of step.matches) matches.push(match);
        const isCapped = matches.length > MAX_MATCHES;
        from = isCapped ? undefined : step.next;
        const shown = matches.slice(0, MAX_MATCHES);
        setFound({ key, matches: shown, isRunning: from !== undefined, isCapped });
      }
    };
    const timer = setTimeout(() => {
      search().catch((err: unknown) => {
        if (isCurrent) setFound({ ...IDLE, key, error: errorMessage(err) });
      });
    }, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [bodyId, query, key]);
  if (bodyId === undefined || query === '') return IDLE;
  return found?.key === key ? found : { ...IDLE, isRunning: true };
}
