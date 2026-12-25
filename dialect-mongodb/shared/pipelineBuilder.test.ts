import { describe, expect, it } from 'vitest';
import {
  openPipeline,
  pipelineReducer,
  type PipelineAction,
  type PipelineBuilder
} from './pipelineBuilder';

const after = (state: PipelineBuilder, ...actions: PipelineAction[]) =>
  actions.reduce(pipelineReducer, state);
const shape = ({ stages }: PipelineBuilder) =>
  stages.map(({ operator, enabled }) => (enabled ? operator : `(${operator})`));

const TEXT = `[
  // paid only
  { $match: { status: "paid" } },
  // { $limit: 5 },
  { $sort: { total: -1 } }
]`;

describe('a pipeline as text and stages', () => {
  it('opens empty, and reads what was saved', () => {
    expect(openPipeline()).toMatchObject({ text: '[]', stages: [], problems: [] });
    expect(shape(openPipeline(TEXT))).toEqual(['$match', '($limit)', '$sort']);
  });

  it('writes the text again when a stage changes, comments and disabled stages included', () => {
    const start = openPipeline(TEXT);
    const [match, limit] = start.stages;
    const moved = after(
      start,
      { type: 'setBody', id: match.id, body: '{ status: "open" }' },
      { type: 'move', id: limit.id, by: 1 }
    );
    expect(moved.text).toBe(`[
  // paid only
  { $match: { status: "open" } },
  { $sort: { total: -1 } },
  // { $limit: 5 }
]`);
    expect(shape(openPipeline(moved.text))).toEqual(shape(moved));
  });

  it('keeps the stages it knows when the text changes', () => {
    const start = openPipeline(TEXT);
    const typed = after(start, { type: 'setText', text: TEXT.replace('"paid"', '"open"') });
    expect(typed.stages.map(({ id }) => id)).toEqual(start.stages.map(({ id }) => id));
    expect(typed.text).toContain('"open"');
  });

  it('adds, duplicates, turns off and removes stages, each with an id of its own', () => {
    let state = after(openPipeline(), { type: 'add', operator: '$match' });
    const first = state.stages[0].id;
    state = after(
      state,
      { type: 'add', operator: '$limit', afterId: first },
      { type: 'duplicate', id: first },
      { type: 'setEnabled', id: first, enabled: false }
    );
    expect(shape(state)).toEqual(['($match)', '$match', '$limit']);
    expect(new Set(state.stages.map(({ id }) => id)).size).toBe(3);
    expect(shape(after(state, { type: 'remove', id: first }))).toEqual(['$match', '$limit']);
  });

  it('moves no stage past an end', () => {
    const start = openPipeline(TEXT);
    expect(after(start, { type: 'move', id: start.stages[0].id, by: -1 })).toBe(start);
    expect(after(start, { type: 'move', id: start.stages[2].id, by: 1 })).toBe(start);
  });

  it('gives a new operator its own first body, unless the user wrote one', () => {
    const untouched = after(openPipeline(), { type: 'add', operator: '$limit' });
    const { id } = untouched.stages[0];
    const change = { type: 'setOperator', id, operator: '$count' } as const;
    expect(after(untouched, change).stages[0].body).toBe('"count"');
    const written = after(untouched, { type: 'setBody', id, body: '7' }, change);
    expect(written.stages[0]).toMatchObject({ operator: '$count', body: '7' });
  });

  it('keeps a stage with a mistake, and says where it is in the text', () => {
    const start = openPipeline(TEXT);
    const broken = after(start, { type: 'setBody', id: start.stages[0].id, body: '{ status: ' });
    expect(broken.lock).toBeUndefined();
    expect(broken.stages).toHaveLength(3);
    expect(broken.problems[0]).toMatchObject({ line: 3 });
    const mended = after(broken, { type: 'setBody', id: start.stages[0].id, body: '{}' });
    expect(mended.problems).toEqual([]);
  });
});

describe('what a change of a stage would lose', () => {
  const remove = (state: PipelineBuilder) =>
    after(state, { type: 'remove', id: state.stages[0].id });

  it('locks the stages while the text is no list, and keeps both', () => {
    const typed = after(openPipeline(TEXT), { type: 'setText', text: 'db.orders.find()' });
    expect(typed).toMatchObject({ text: 'db.orders.find()', lock: { kind: 'unreadable' } });
    expect(typed.stages).toHaveLength(3);
    expect(remove(typed)).toBe(typed);
    expect(after(typed, { type: 'setText', text: TEXT }).lock).toBeUndefined();
  });

  it.each([
    ['text behind the list', '[{ $limit: 5 }] and more'],
    ['a comment with no stage to hold it', '[ /* later */ ]']
  ])('locks them for %s', (_what, text) => {
    const state = openPipeline(text);
    expect(state).toMatchObject({ text, lock: { kind: 'partly' } });
    expect(after(state, { type: 'add', operator: '$match' })).toBe(state);
  });

  it('gives a comment between two stages of one line to the one it stands before', () => {
    const { stages } = openPipeline(
      '[{ $match: {} }, /* mine */ { $limit: 7 } /* its own */, { $skip: 1 }]'
    );
    expect(stages.map(({ comment }) => comment)).toEqual([undefined, 'mine\nits own', undefined]);
  });

  it.each([
    ['quotes, commas and layout', '[{\'$limit\':5,},{"$skip" : 1}];'],
    ['comments of every kind', '[ /* a */ { /* b */ $limit: 5 } // c\n, { $skip: 1 } ]'],
    ['a list that is not closed yet', '[{ $limit: 5 }, { $skip: 1 }']
  ])('does not for %s', (_what, text) => {
    const state = openPipeline(text);
    expect(state.lock).toBeUndefined();
    expect(shape(state)).toEqual(['$limit', '$skip']);
  });
});
