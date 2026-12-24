import { describe, expect, it } from 'vitest';
import {
  firstSearch,
  leftBehind,
  planPreview,
  PREVIEW_DOCUMENTS,
  PREVIEW_INPUT_DOCUMENTS,
  writtenBy
} from './pipelineOps';
import { readStageBody } from './pipelineStages';
import { shellText } from './mongoShellText';

function pipelineOf(text: string) {
  const read = readStageBody(text);
  if (!read.ok || read.value.kind !== 'array') throw new Error(`no pipeline: ${text}`);
  return read.value;
}

function plan(text: string) {
  const { pipeline, limitedAt } = planPreview(pipelineOf(text));
  return { stages: pipeline.items.map(stage => shellText(stage)), limitedAt };
}

const END = `{ $limit: ${PREVIEW_DOCUMENTS + 1} }`;
const INPUT = `{ $limit: ${PREVIEW_INPUT_DOCUMENTS} }`;

describe('planPreview', () => {
  it('only ends early where every stage gives documents as it reads them', () => {
    expect(plan('[{ $match: { a: 1 } }, { $unwind: "$b" }]')).toEqual({
      stages: ['{ $match: { a: 1 } }', '{ $unwind: "$b" }', END],
      limitedAt: undefined
    });
  });

  it('limits what goes into the first stage that reads everything, behind the filter', () => {
    const { stages, limitedAt } = plan(
      '[{ $match: { a: 1 } }, { $group: { _id: 1 } }, { $sort: { _id: 1 } }]'
    );
    expect(limitedAt).toBe('$group');
    expect(stages[0]).toBe('{ $match: { a: 1 } }');
    expect(stages[1]).toBe(INPUT);
    expect(stages.filter(stage => stage === INPUT)).toHaveLength(1);
    expect(stages.at(-1)).toBe(END);
  });

  it.each([
    '[{ $limit: 50 }, { $sort: { a: 1 } }]',
    '[{ $sample: { size: 50 } }, { $group: { _id: 1 } }]',
    '[{ $vectorSearch: { index: "v", limit: 50 } }, { $group: { _id: 1 } }]'
  ])('leaves %s alone: it is small already', text => {
    expect(plan(text).limitedAt).toBeUndefined();
  });

  it.each([
    ['[{ $limit: 1000000 }, { $sort: { a: 1 } }]', '$sort'],
    ['[{ $limit: 50 }, { $unwind: "$b" }, { $sort: { a: 1 } }]', '$sort'],
    ['[{ $limit: 50 }, { $densify: { field: "a" } }, { $sort: { a: 1 } }]', '$sort'],
    ['[{ $match: {} }, { $sample: { size: 5 } }]', '$sample']
  ])('limits %s at %s', (text, operator) => {
    expect(plan(text).limitedAt).toBe(operator);
  });
});

describe('sorts in a preview', () => {
  const sorts = (text: string) => plan(text).stages.filter(stage => stage.includes('$sort'));

  it('leave no tie open, so that each stage is shown the same documents', () => {
    expect(sorts('[{ $match: {} }, { $sort: { a: -1 } }, { $limit: 5 }]')).toEqual([
      '{ $sort: { a: -1, _id: 1 } }'
    ]);
  });

  it.each([
    ['with an order for _id', '[{ $sort: { _id: -1, a: 1 } }]'],
    ['by a part of _id', '[{ $sort: { "_id.a": 1 } }]'],
    ['after a stage that makes its own _id', '[{ $group: { _id: "$tags" } }, { $sort: { n: 1 } }]'],
    ['of something that is no list of keys', '[{ $sort: 1 }]'],
    ['without a key', '[{ $sort: {} }]']
  ])('stay as they are %s', (_what, text) => {
    expect(sorts(text)).toEqual(
      pipelineOf(text)
        .items.map(stage => shellText(stage))
        .filter(stage => stage.includes('$sort'))
    );
  });
});

describe('a search in a preview', () => {
  it('stays the first stage, with its input limit and stable sorts behind it', () => {
    expect(plan('[{ $search: { index: "s" } }, { $sort: { a: 1 } }]').stages).toEqual([
      '{ $search: { index: "s" } }',
      INPUT,
      '{ $sort: { a: 1, _id: 1 } }',
      END
    ]);
  });

  it('is found only at the start', () => {
    const search = firstSearch(pipelineOf('[{ $searchMeta: { index: "s" } }, { $limit: 1 }]'));
    expect(search?.operator).toBe('$searchMeta');
    expect(firstSearch(pipelineOf('[{ $match: {} }, { $search: {} }]'))).toBeUndefined();
    expect(firstSearch(pipelineOf('[]'))).toBeUndefined();
  });
});

describe('leftBehind', () => {
  const merge = pipelineOf('[{ $merge: "copy" }]');
  const out = pipelineOf('[{ $out: "copy" }]');

  it('never says that nothing was written', () => {
    expect(leftBehind(merge, false)).toBe(
      'Documents that $merge had already changed stay changed.'
    );
    expect(leftBehind(merge, true)).toContain('It may also have finished.');
    expect(leftBehind(out, true)).toContain('may have happened');
    expect(leftBehind(out, false)).toBe('');
  });
});

describe('writtenBy', () => {
  it.each([
    ['[{ $limit: 1 }, { $out: "copy" }]', '$out replaces everything in "shop.copy".'],
    ['[{ $out: { db: "other", coll: "copy" } }]', '$out replaces everything in "other.copy".'],
    ['[{ $merge: "copy" }]', '$merge changes documents in "shop.copy".'],
    [
      '[{ $merge: { into: { db: "b", coll: "c" }, on: "_id" } }]',
      '$merge changes documents in "b.c".'
    ],
    ['[{ $limit: 1 }]', undefined],
    ['[]', undefined]
  ])('says what %s does', (text, words) => {
    expect(writtenBy(pipelineOf(text), 'shop')).toBe(words);
  });
});
