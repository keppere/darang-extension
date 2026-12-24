import { describe, expect, it } from 'vitest';
import { shownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { mongoObject, mongoString } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionInfo, MongoPageStart } from '@ext/dialect-mongodb/shared/ops';
import {
  createDocumentsState,
  documentsReducer,
  rangeText,
  type DocumentsAction,
  type DocumentsState
} from './documentsState';

const COLLECTION: MongoCollectionInfo = {
  kind: 'collection',
  isCapped: false,
  hasTransactions: false,
  optionsEjson: '{}'
};
const NEXT: MongoPageStart = { kind: 'after', idEjson: '{"$numberInt":"2"}' };

const after = (state: DocumentsState, ...actions: DocumentsAction[]) =>
  actions.reduce(documentsReducer, state);

function documents(count: number) {
  return Array.from({ length: count }, (_, at) =>
    shownDocument({ kind: 'document', documentEjson: `{"_id":"${at}"}`, byteLength: 20 })
  );
}

function loadId(state: DocumentsState): number {
  if (state.load.kind !== 'loading') throw new Error('nothing is loading');
  return state.load.id;
}

function answered(state: DocumentsState, count: number, next?: MongoPageStart): DocumentsState {
  const id = loadId(state);
  const page = { documents: documents(count), next, sortsInMemory: false };
  return after(state, { type: 'pageLoaded', id, ...page });
}

function withInfo(state: DocumentsState, info = COLLECTION): DocumentsState {
  if (state.info.kind !== 'loading') throw new Error('the info is not loading');
  return after(state, { type: 'infoLoaded', id: state.info.id, info });
}

const edit = (text: string): DocumentsAction => ({ type: 'edit', field: 'filter', text });

describe('running a query', () => {
  it('sends each part as EJSON and starts at the first page', () => {
    const second = after(answered(createDocumentsState(), 2, NEXT), { type: 'next' });
    const state = after(
      second,
      edit('{ n: 1 }'),
      { type: 'edit', field: 'sort', text: '{ n: -1 }' },
      { type: 'edit', field: 'projection', text: '{}' },
      { type: 'run' }
    );
    expect(state.query).toEqual({
      filterEjson: '{"n":{"$numberInt":"1"}}',
      sortEjson: '{"n":{"$numberInt":"-1"}}'
    });
    expect(state.load).toMatchObject({ kind: 'loading', trail: [{ offset: 0 }] });
  });

  it('keeps the page and shows the field when a part cannot be read', () => {
    const loaded = answered(createDocumentsState(), 1);
    const state = after(loaded, { type: 'edit', field: 'sort', text: '{ n: x }' }, { type: 'run' });
    expect(state.load.kind).toBe('idle');
    expect(state.page).toBe(loaded.page);
    expect(state.problems.sort).toMatchObject({ start: 5, end: 6 });
    expect(state.showsOptions).toBe(true);
    const corrected = after(state, { type: 'edit', field: 'sort', text: '{ n: 1 }' });
    expect(corrected.problems.sort).toBeUndefined();
  });

  it('resets every part and runs again', () => {
    const state = after(
      createDocumentsState(),
      edit('{ a: 1 }'),
      { type: 'run' },
      { type: 'reset' }
    );
    expect(state.draft.filter).toBe('');
    expect(state.query.filterEjson).toBeUndefined();
    expect(state.load.kind).toBe('loading');
  });
});

describe('answers', () => {
  it('ignores the answer to a request that was replaced', () => {
    const first = createDocumentsState();
    const second = after(first, edit('{ a: 1 }'), { type: 'run' });
    const late = { documents: documents(3), sortsInMemory: false };
    expect(after(second, { type: 'pageLoaded', id: loadId(first), ...late })).toBe(second);
    expect(after(second, { type: 'pageFailed', id: loadId(first), message: 'late' })).toBe(second);
  });

  it('ignores the answer after Stop, and Run again asks for the same page', () => {
    const first = createDocumentsState();
    const stopped = after(first, { type: 'stop' });
    expect(stopped.load.kind).toBe('stopped');
    const late = { documents: documents(3), sortsInMemory: false };
    expect(after(stopped, { type: 'pageLoaded', id: loadId(first), ...late })).toBe(stopped);
    expect(after(stopped, { type: 'retry' }).load).toMatchObject({ trail: [{ offset: 0 }] });
  });

  it('keeps the page when the next one fails, and retries that next one', () => {
    const loaded = answered(createDocumentsState(), 2, NEXT);
    const loading = after(loaded, { type: 'next' });
    const failed = after(loading, { type: 'pageFailed', id: loadId(loading), message: 'lost' });
    expect(failed.page).toBe(loaded.page);
    expect(after(failed, { type: 'retry' }).load).toMatchObject({
      trail: [{ offset: 0 }, { offset: 2, start: NEXT }]
    });
  });

  it('takes the documents of the earlier query away when the new one fails or is stopped', () => {
    const loaded = answered(createDocumentsState(), 2, NEXT);
    const loading = after(loaded, edit('{ a: 1 }'), { type: 'run' });
    expect(loading.page).toBe(loaded.page);
    const failed = after(loading, { type: 'pageFailed', id: loadId(loading), message: 'no' });
    expect(failed.page).toBeUndefined();
    expect(after(loading, { type: 'stop' }).page).toBeUndefined();
  });

  it('does not page through the earlier query while a new one loads', () => {
    const loading = after(answered(createDocumentsState(), 2, NEXT), { type: 'run' });
    expect(after(loading, { type: 'next' })).toBe(loading);
  });
});

describe('paging', () => {
  it('goes forward and back along the way it came', () => {
    const second = answered(after(answered(createDocumentsState(), 2, NEXT), { type: 'next' }), 1);
    expect(rangeText(second.page!, second.count)).toBe('3 to 3 of 3');
    expect(after(second, { type: 'next' })).toBe(second);
    expect(after(second, { type: 'previous' }).load).toMatchObject({ trail: [{ offset: 0 }] });
  });

  it('refreshes the page it is on and starts over for another page size', () => {
    const second = answered(after(answered(createDocumentsState(), 2, NEXT), { type: 'next' }), 1);
    expect(after(second, { type: 'refresh' }).load).toMatchObject({ trail: second.page?.trail });
    const resized = after(second, { type: 'setPageSize', pageSize: 50 });
    expect(resized).toMatchObject({ pageSize: 50, load: { trail: [{ offset: 0 }] } });
  });
});

describe('counting', () => {
  const counted = (state: DocumentsState, count: number, isEstimate: boolean) => {
    if (state.count.kind !== 'counting') throw new Error('nothing is counted');
    return after(state, { type: 'counted', id: state.count.id, result: { count, isEstimate } });
  };

  it('estimates a collection by itself, once', () => {
    const state = answered(withInfo(createDocumentsState()), 20, NEXT);
    expect(state.count).toMatchObject({ kind: 'counting', isExact: false });
    const known = counted(state, 2_400_000, true);
    expect(rangeText(known.page!, known.count)).toBe('1 to 20 of about 2,400,000');
    expect(after(known, { type: 'next' }).count).toBe(known.count);
  });

  it('does not count a view or a filtered collection until it is asked to', () => {
    expect(withInfo(createDocumentsState(), { ...COLLECTION, kind: 'view' }).count.kind).toBe(
      'none'
    );
    const filtered = after(withInfo(createDocumentsState()), edit('{ a: 1 }'), { type: 'run' });
    expect(filtered.count.kind).toBe('none');
    const asked = after(filtered, { type: 'countExactly' });
    expect(asked.count).toMatchObject({ kind: 'counting', isExact: true });
    expect(counted(asked, 57, false).count).toMatchObject({ count: 57, isEstimate: false });
  });

  it('shows why an exact count failed but says nothing of an estimate', () => {
    const estimating = withInfo(createDocumentsState());
    const exact = after(estimating, { type: 'countExactly' });
    const failure = (state: DocumentsState) =>
      after(state, { type: 'countFailed', id: state.lastId, message: 'too slow' }).count;
    expect(failure(estimating)).toEqual({ kind: 'none' });
    expect(failure(exact)).toEqual({ kind: 'failed', message: 'too slow' });
  });

  it('goes back to the estimate when an exact count is stopped', () => {
    const state = after(
      withInfo(createDocumentsState()),
      { type: 'countExactly' },
      { type: 'stopCount' }
    );
    expect(state.count).toMatchObject({ kind: 'counting', isExact: false });
  });
});

describe('collection details', () => {
  it('asks again on refresh when they could not be read', () => {
    const loaded = answered(createDocumentsState(), 1);
    const failed = after(loaded, { type: 'infoFailed', id: 2, message: 'not allowed' });
    expect(failed.info).toEqual({ kind: 'failed', message: 'not allowed' });
    expect(after(failed, { type: 'refresh' }).info.kind).toBe('loading');
  });
});

describe('stubs', () => {
  const stub = shownDocument({ kind: 'stub', keyEjson: '{"_id":"big"}', byteLength: 3_000_000 });
  const start = createDocumentsState();
  const page = after(start, {
    type: 'pageLoaded',
    id: loadId(start),
    documents: [...documents(1), stub],
    sortsInMemory: false
  });
  const reading = after(page, { type: 'readStub', at: 1 });
  const id = reading.stubRead?.id ?? -1;

  it('puts the loaded document in its place and keeps its size', () => {
    const value = mongoObject([['_id', mongoString('big')]]);
    const loaded = after(reading, { type: 'stubLoaded', id, value });
    expect(loaded.page?.documents[1]).toEqual({ kind: 'document', value, byteLength: 3_000_000 });
    expect(loaded.stubRead).toBeUndefined();
  });

  it('says when it is gone or could not be loaded', () => {
    expect(after(reading, { type: 'stubLoaded', id }).page?.documents[1].kind).toBe('gone');
    const failed = after(reading, { type: 'stubFailed', id, message: 'lost' });
    expect(failed.page?.documents[1]).toMatchObject({ kind: 'stub', error: 'lost' });
  });

  it('drops its answer once another page was asked for', () => {
    const refreshed = after(reading, { type: 'refresh' });
    expect(after(refreshed, { type: 'stubLoaded', id })).toBe(refreshed);
  });
});
