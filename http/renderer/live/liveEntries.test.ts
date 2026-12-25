import { describe, expect, it } from 'vitest';
import type { LiveEntry, LivePage } from '@ext/http/shared/live.types';
import {
  earlierPage,
  laterPage,
  liveEntriesReducer,
  nextToRead,
  NO_ENTRIES,
  type LiveEntries
} from './liveEntries';

const page = (from: number, to: number, firstId = 1): LivePage => ({
  entries: Array.from({ length: to - from + 1 }, (_, index): LiveEntry => ({
    id: from + index,
    at: 0,
    from: 'server',
    kind: 'text',
    preview: '',
    size: 0,
    hasMore: false
  })),
  nextId: to + 1,
  firstId
});
const ids = ({ entries }: LiveEntries) => [entries.at(0)?.id, entries.at(-1)?.id];
const after = (state: LiveEntries, ...pages: LivePage[]) =>
  pages.reduce((now, next) => liveEntriesReducer(now, { type: 'arrived', page: next }), state);

describe('the entries on screen', () => {
  it('are the last page of the log as it grows', () => {
    expect(nextToRead(NO_ENTRIES, 1)).toBeUndefined();
    const some = after(NO_ENTRIES, page(1, 150));
    expect(nextToRead(some, 161)).toBe(151);
    const more = after(some, page(151, 250));
    expect(ids(more)).toEqual([51, 250]);
    expect(nextToRead(more, 251)).toBeUndefined();
  });

  it('take a page that comes twice once', () => {
    expect(after(NO_ENTRIES, page(1, 5), page(1, 5)).entries).toHaveLength(5);
  });

  it('do not go back to an older state of the log when reads end in the other order', () => {
    const now = after(NO_ENTRIES, page(351, 550, 50), page(301, 500, 1));
    expect(now).toMatchObject({ firstId: 50, nextId: 551 });
    expect(ids(now)).toEqual([351, 550]);
  });

  it('have no gap after a burst', () => {
    const state = after(NO_ENTRIES, page(1, 10));
    expect(nextToRead(state, 1001)).toBe(801);
    expect(ids(after(state, page(801, 1000)))).toEqual([801, 1000]);
  });

  it('stay as they are once the user went back, until they follow again', () => {
    const end = after(NO_ENTRIES, page(801, 1000, 301));
    expect(earlierPage(end)).toBe(601);
    const back = liveEntriesReducer(end, { type: 'went-back', page: page(601, 800, 301) });
    expect(ids(after(back, page(1001, 1002)))).toEqual([601, 800]);
    expect(nextToRead(back, 1003)).toBeUndefined();
    expect(laterPage(back, 1003)).toBe(801);
    const again = liveEntriesReducer(back, { type: 'follow' });
    expect(nextToRead(again, 1003)).toBe(803);
    expect(ids(after(again, page(803, 1002, 301)))).toEqual([803, 1002]);
  });

  it('end where the log begins', () => {
    const state = liveEntriesReducer(NO_ENTRIES, { type: 'went-back', page: page(301, 400, 301) });
    expect(earlierPage(state)).toBeUndefined();
  });
});
