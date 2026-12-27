import { describe, expect, it } from 'vitest';
import { keyOf, rowOf } from './keyList.fixtures';
import {
  LIST_START,
  hasMoreKeys,
  initialKeyList,
  redisKeyListReducer,
  type RedisKeyListAction,
  type RedisKeyListState,
  type RedisKeyQuery
} from './redisKeyListReducer';

const EVERY_KEY: RedisKeyQuery = { search: { mode: 'name', text: '', type: '' }, sort: null };
const CART: RedisKeyQuery['search'] = { mode: 'name', text: 'cart', type: '' };

const run = (state: RedisKeyListState, ...actions: RedisKeyListAction[]) =>
  actions.reduce(redisKeyListReducer, state);

const names = (state: RedisKeyListState) => state.rows.map(({ key }) => key.display);

/** Two keys shown, one waiting, and the server has more. */
const loaded = run(
  initialKeyList(EVERY_KEY),
  {
    type: 'loaded',
    requestId: 1,
    rows: [rowOf('a'), rowOf('b')],
    position: { ...LIST_START, waiting: [keyOf('c')] },
    databaseSize: 12
  },
  { type: 'finished', requestId: 1, elapsedMs: 6 }
);

describe('redisKeyListReducer', () => {
  it('replaces the rows with the first part of an answer and adds the parts after it', () => {
    const searched = run(loaded, { type: 'search', search: CART });
    // The rows of the last search stay until there are new ones.
    expect(names(searched)).toEqual(['a', 'b']);
    expect(searched.shown).toBe(loaded.shown);
    const requestId = searched.request?.id ?? 0;
    const first = run(searched, {
      type: 'loaded',
      requestId,
      rows: [rowOf('cart:1')],
      position: LIST_START
    });
    expect(names(first)).toEqual(['cart:1']);
    expect(first.shown.search).toBe(CART);
    const second = run(first, {
      type: 'loaded',
      requestId,
      rows: [rowOf('cart:2')],
      position: { ...LIST_START, isComplete: true }
    });
    expect(names(second)).toEqual(['cart:1', 'cart:2']);
    expect(hasMoreKeys(second)).toBe(false);
  });

  it('ignores the answer of a request that another one replaced', () => {
    const searched = run(loaded, { type: 'search', search: CART });
    expect(
      run(
        searched,
        { type: 'loaded', requestId: 1, rows: [rowOf('late')], position: LIST_START },
        { type: 'failed', requestId: 1, message: 'late' },
        { type: 'finished', requestId: 1, elapsedMs: 1 }
      )
    ).toEqual(searched);
  });

  it('loads one page at a time, and none after the last', () => {
    const more = run(loaded, { type: 'loadMore' });
    expect(more.request).toMatchObject({ kind: 'more', count: 200 });
    expect(run(more, { type: 'loadMore' })).toBe(more);
    const complete = { ...loaded, position: { ...LIST_START, isComplete: true } };
    expect(run(complete, { type: 'loadMore' })).toBe(complete);
  });

  it('sorts the shown rows without a read, and reads again for a sort by the server', () => {
    const local = run(loaded, {
      type: 'sort',
      sort: { column: 'Memory', direction: 'DESC', type: 'local' }
    });
    expect(local.request).toBeNull();
    expect(local.shown.sort?.column).toBe('Memory');
    const database = run(local, {
      type: 'sort',
      sort: { column: 'Memory', direction: 'DESC', type: 'database' }
    });
    expect(database.request?.kind).toBe('first');
    // Until the keys are in that order, the header must not say so.
    expect(database.shown.sort?.type).toBe('local');
  });

  it('keeps rows and their order when a sort is stopped or fails', () => {
    const sorting = run(
      loaded,
      { type: 'sort', sort: { column: 'Memory', direction: 'ASC', type: 'database' } },
      { type: 'sortProgress', requestId: 2, read: 5000 }
    );
    expect(sorting.sortProgress).toBe(5000);
    for (const stopped of [
      run(sorting, { type: 'stop' }),
      run(sorting, { type: 'failed', requestId: 2, message: 'too many' })
    ]) {
      expect(stopped).toMatchObject({ request: null, query: loaded.query, rows: loaded.rows });
      expect(stopped.sortProgress).toBeUndefined();
    }
  });

  it('shows no rows of the old search when the new one is stopped before its first', () => {
    const stopped = run(loaded, { type: 'search', search: CART }, { type: 'stop' });
    expect(stopped.rows).toEqual([]);
    expect(stopped.shown.search).toBe(CART);
    expect(hasMoreKeys(stopped)).toBe(true);
  });

  it('has nothing to go on from when the first read fails', () => {
    const failed = run(initialKeyList(EVERY_KEY), { type: 'failed', requestId: 1, message: 'no' });
    expect(failed).toMatchObject({ error: 'no', rows: [] });
    expect(hasMoreKeys(failed)).toBe(false);
    expect(run(failed, { type: 'refresh' }).request?.kind).toBe('first');
  });

  it('drops a sort that belongs to the other kind of search, or to another index', () => {
    const sorted = run(loaded, {
      type: 'sort',
      sort: { column: 'Length', direction: 'ASC', type: 'local' }
    });
    const content = { mode: 'content', index: 'idx', query: '*', fields: ['roast'] } as const;
    expect(run(sorted, { type: 'search', search: CART }).query.sort).not.toBeNull();
    const byContent = run(
      sorted,
      { type: 'search', search: content },
      { type: 'sort', sort: { column: 'roast', direction: 'ASC', type: 'database' } }
    );
    expect(run(sorted, { type: 'search', search: content }).query.sort).toBeNull();
    const again = { ...content, query: '@roast:dark' };
    expect(run(byContent, { type: 'search', search: again }).query.sort).not.toBeNull();
    const other = { ...content, index: 'idx:other' };
    expect(run(byContent, { type: 'search', search: other }).query.sort).toBeNull();
  });

  it('reads as many rows again as are shown, within bounds', () => {
    const count = (rows: number) =>
      run(
        { ...loaded, rows: Array.from({ length: rows }, (_, i) => rowOf(`k${i}`)) },
        { type: 'refresh' }
      ).request?.count;
    expect([count(2), count(600), count(5000)]).toEqual([200, 600, 1000]);
  });

  it('puts a changed row in its place, a renamed one too, and a new one on top', () => {
    const renamed = run(loaded, {
      type: 'rowRead',
      row: rowOf('b2'),
      previousKey: keyOf('b').bytes
    });
    expect(names(renamed)).toEqual(['a', 'b2']);
    const created = run(renamed, {
      type: 'rowRead',
      row: rowOf('new'),
      previousKey: keyOf('new').bytes
    });
    expect(names(created)).toEqual(['new', 'a', 'b2']);
  });

  it('forgets deleted keys, shown or waiting, and counts them off', () => {
    const left = run(loaded, {
      type: 'rowsRemoved',
      keys: [keyOf('a').bytes, keyOf('c').bytes]
    });
    expect(names(left)).toEqual(['b']);
    expect(left.position.waiting).toEqual([]);
    expect(left.databaseSize).toBe(11);
  });
});
