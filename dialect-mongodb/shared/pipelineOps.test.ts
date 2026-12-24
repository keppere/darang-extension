import { describe, expect, it } from 'vitest';
import { planPreview, PREVIEW_DOCUMENTS, PREVIEW_INPUT_DOCUMENTS, writtenBy } from './pipelineOps';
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
    '[{ $sample: { size: 50 } }, { $group: { _id: 1 } }]'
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
