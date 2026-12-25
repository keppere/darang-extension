import { LIVE_LIMITS, type LiveEntry, type LivePage } from '@ext/http/shared/live.types';

const PAGE = LIVE_LIMITS.page;

/** The part of a log that is on screen: its end as it grows, or a page the user went back to. */
export interface LiveEntries {
  entries: readonly LiveEntry[];
  isFollowing: boolean;
  /** The first entry the log still has. */
  firstId: number;
  /** The id its next entry gets, as far as was read. */
  nextId: number;
  /** Why it could not be read. */
  error?: string;
}

export type LiveEntriesAction =
  | { type: 'arrived'; page: LivePage }
  | { type: 'went-back'; page: LivePage }
  | { type: 'failed'; message: string }
  | { type: 'pause' }
  | { type: 'follow' };

export const NO_ENTRIES: LiveEntries = { entries: [], isFollowing: true, firstId: 1, nextId: 1 };

export function liveEntriesReducer(state: LiveEntries, action: LiveEntriesAction): LiveEntries {
  switch (action.type) {
    case 'arrived': {
      // One that was asked for before the user went back.
      if (!state.isFollowing) return state;
      const { entries } = action.page;
      const last = state.entries.at(-1)?.id ?? 0;
      const added = entries.filter(({ id }) => id > last);
      const now = { ...state, ...bounds(state, action.page), error: undefined };
      if (added.length === 0) return now;
      const isNext = added[0].id === last + 1;
      return { ...now, entries: [...(isNext ? state.entries : []), ...added].slice(-PAGE) };
    }
    case 'went-back':
      return {
        ...bounds(state, action.page),
        entries: action.page.entries,
        isFollowing: false
      };
    case 'failed':
      return { ...state, error: action.message };
    case 'pause':
      return state.isFollowing ? { ...state, isFollowing: false } : state;
    case 'follow':
      return { ...state, isFollowing: true };
    default:
      return action satisfies never;
  }
}

/** Two reads can end in the other order, and a log only moves on. */
const bounds = (state: LiveEntries, page: LivePage): Pick<LiveEntries, 'firstId' | 'nextId'> => ({
  firstId: Math.max(state.firstId, page.firstId),
  nextId: Math.max(state.nextId, page.nextId)
});

/** Where to read on to have the last page of a log, or nothing when all of it is there. */
export function nextToRead(
  { entries, isFollowing }: Pick<LiveEntries, 'entries' | 'isFollowing'>,
  nextId: number
): number | undefined {
  if (!isFollowing) return undefined;
  const from = Math.max((entries.at(-1)?.id ?? 0) + 1, nextId - PAGE);
  return from < nextId ? from : undefined;
}

/** The start of the page before what is shown. */
export const earlierPage = ({ entries, firstId }: LiveEntries): number | undefined =>
  entries.length > 0 && entries[0].id > firstId
    ? Math.max(firstId, entries[0].id - PAGE)
    : undefined;

export const laterPage = ({ entries }: LiveEntries, nextId: number): number | undefined => {
  const last = entries.at(-1);
  return last && last.id + 1 < nextId ? last.id + 1 : undefined;
};
