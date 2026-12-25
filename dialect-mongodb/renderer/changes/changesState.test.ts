import { describe, expect, it } from 'vitest';
import type { MongoChange, MongoChangesItem } from '@ext/dialect-mongodb/shared/changes';
import {
  changesReducer,
  createChangesState,
  filterConfirmations,
  MAX_CHANGES,
  wantsStream,
  type ChangesAction,
  type ChangesState
} from './changesState';

function item(n: number, change: Partial<MongoChange> = {}): MongoChangesItem {
  return {
    kind: 'change',
    change: { operation: 'insert', at: n, ...change },
    positionEjson: `p${n}`
  };
}

const after = (state: ChangesState, ...actions: ChangesAction[]) =>
  actions.reduce(changesReducer, state);
const received = (...items: MongoChangesItem[]): ChangesAction => ({
  type: 'received',
  items,
  dropped: 0
});
const START = createChangesState();

describe('changes that arrive', () => {
  it('come first in the list, and the last one is where the next stream goes on', () => {
    const state = after(START, received(item(1), item(2)), received(item(3)));
    expect(state.entries.map(({ change }) => change.at)).toEqual([3, 2, 1]);
    expect(new Set(state.entries.map(({ id }) => id)).size).toBe(3);
    expect(state.positionEjson).toBe('p3');
  });

  it('push out the oldest ones and are counted', () => {
    const many = Array.from({ length: MAX_CHANGES + 5 }, (_, n) => item(n));
    const state = after(START, { type: 'received', items: many, dropped: 2 });
    expect(state.entries).toHaveLength(MAX_CHANGES);
    expect(state.entries[0].change.at).toBe(MAX_CHANGES + 4);
    expect(state.missing).toBe(7);
    expect(after(state, { type: 'clear' })).toMatchObject({ entries: [], missing: 0 });
  });

  it('push out others by their size, but never the newest', () => {
    const large = { documentEjson: 'x'.repeat(20 * 1024 * 1024) };
    const state = after(START, received(item(1, large)), received(item(2, large)));
    expect(state.entries.map(({ change }) => change.at)).toEqual([2]);
    expect(state.missing).toBe(1);
  });
});

describe('the stream', () => {
  const watching = after(
    START,
    received({ kind: 'watching', positionEjson: 'p0', isSharded: false })
  );

  it('goes on from its position after a pause', () => {
    const paused = after(watching, { type: 'pause' });
    expect(wantsStream(paused)).toBe(false);
    expect(after(paused, received(item(1)))).toBe(paused);
    const resumed = after(paused, { type: 'resume' });
    expect(wantsStream(resumed)).toBe(true);
    expect(resumed).toMatchObject({ positionEjson: 'p0', runId: watching.runId + 1 });
  });

  it('starts again with another query, from the same position', () => {
    const state = after(watching, { type: 'toggleKind', kind: 'update' });
    expect(state.query.kinds).toEqual(['insert', 'delete']);
    expect(state).toMatchObject({ positionEjson: 'p0', runId: watching.runId + 1 });
    expect(after(state, { type: 'toggleKind', kind: 'update' }).query.kinds).toEqual([
      'insert',
      'update',
      'delete'
    ]);
  });

  it('stays paused when the query changes', () => {
    const state = after(watching, { type: 'pause' }, { type: 'toggleDocuments' });
    expect(state.status.kind).toBe('paused');
    expect(state.query.withDocuments).toBe(false);
  });

  it('can start from now after it ended or failed', () => {
    const over = after(watching, received({ kind: 'over' }));
    expect(wantsStream(over)).toBe(false);
    expect(over.positionEjson).toBeUndefined();
    const failed = after(watching, { type: 'failed', failure: { message: 'no', code: 'X' } });
    expect(failed.status).toEqual({ kind: 'failed', message: 'no', code: 'X' });
    expect(after(failed, { type: 'resume' }).positionEjson).toBe('p0');
    expect(after(failed, { type: 'watchFromNow' }).positionEjson).toBeUndefined();
  });

  it('says that it is reconnecting until the server answers', () => {
    const lost = after(watching, received({ kind: 'reconnecting', message: 'gone' }));
    expect(lost.status).toEqual({ kind: 'reconnecting', message: 'gone' });
    expect(wantsStream(lost)).toBe(true);
    expect(after(lost, received({ kind: 'watching', isSharded: true }))).toMatchObject({
      status: { kind: 'watching' },
      positionEjson: 'p0',
      isSharded: true
    });
  });
});

describe('the filter', () => {
  const typed = (text: string) =>
    after(START, { type: 'editFilter', text }, { type: 'applyFilter' });

  it('is read as shell text, and a wrong one keeps the stream that runs', () => {
    expect(typed('{ "fullDocument.n": 1 }').query.filterEjson).toBe(
      '{"fullDocument.n":{"$numberInt":"1"}}'
    );
    expect(typed('{}').query.filterEjson).toBeUndefined();
    const wrong = typed('{ n: ');
    expect(wrong.problem).toBeDefined();
    expect(wrong.runId).toBe(START.runId);
  });

  it('needs a word before it runs JavaScript', () => {
    expect(filterConfirmations('{ operationType: "insert" }')).toEqual([]);
    expect(filterConfirmations('{ $where: "true" }').join()).toContain('$where');
  });
});
