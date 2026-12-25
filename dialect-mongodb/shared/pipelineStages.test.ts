import { describe, expect, it } from 'vitest';
import { shellText } from './mongoShellText';
import { parseMongoScript } from './mongoScript';
import {
  offeredStages,
  placeProblem,
  pipelineUpTo,
  previewPipeline,
  readStageBody,
  stageProblem,
  starterBody,
  type PipelineStage
} from './pipelineStages';
import { readPipelineText, writePipelineText } from './pipelineText';

function stage(operator: string, body: string, more: Partial<PipelineStage> = {}): PipelineStage {
  return { id: `${operator}-${body}`, operator, body, enabled: true, ...more };
}

const ALL_STAGES = offeredStages([], true);

function ids(prefix = 'new'): () => string {
  let next = 1;
  return () => `${prefix}${next++}`;
}

function read(text: string, previous: readonly PipelineStage[] = []) {
  const result = readPipelineText(text, previous, ids());
  if (!result.ok) throw new Error(result.problem.message);
  return result;
}

/** `$match {}`, a disabled stage with `off` before it. */
function summary(stages: readonly PipelineStage[]): string[] {
  return stages.map(({ operator, body, enabled }) => `${enabled ? '' : 'off '}${operator} ${body}`);
}

function withoutIds(stages: readonly PipelineStage[]) {
  return stages.map(({ id: _id, ...rest }) => rest);
}

describe('stage bodies', () => {
  it('reads a value', () => {
    const result = readStageBody('{ a: ObjectId("65f0c1a2b3c4d5e6f7a8b9c0") } // why');
    expect(result.ok && shellText(result.value)).toBe(
      '{ a: ObjectId("65f0c1a2b3c4d5e6f7a8b9c0") }'
    );
  });

  it.each([
    ['', 0, 1, 1],
    ['{ a: 1', 6, 1, 7],
    ['{\n  a: foo\n}', 7, 2, 6],
    ['{ a: 1 } }', 10, 1, 11]
  ])('%j has a problem at %i', (body, start, line, column) => {
    expect(stageProblem(stage('$match', body))).toMatchObject({ start, line, column });
  });

  it.each([
    '{} }, { $out: "x"',
    '1, $out: "x"',
    '{} }]); db.a.drop(); db.a.aggregate([{ $match: {}',
    '{} }], { allowDiskUse: true }); //'
  ])('%s cannot bring more than one value', body => {
    expect(stageProblem(stage('$match', body))).toBeDefined();
  });

  it('refuses a name that is no operator', () => {
    expect(stageProblem(stage('match', '{}'))?.message).toMatch(/one operator/);
  });

  it('starts every common stage with a valid body', () => {
    expect(ALL_STAGES).toContain('$lookup');
    for (const operator of ALL_STAGES) {
      expect(stageProblem(stage(operator, starterBody(operator))), operator).toBeUndefined();
    }
    expect(starterBody('$brandNew')).toBe('{}');
  });
});

describe('the pipeline to run', () => {
  const stages = [
    stage('$match', '{ a: 1 }'),
    stage('$sort', '{ a: ', { enabled: false }),
    stage('$limit', '5'),
    stage('$skip', 'oops')
  ];

  it('goes up to a stage and leaves the disabled ones out', () => {
    const result = pipelineUpTo(stages, stages[2].id);
    expect(result.ok && shellText(result.pipeline)).toBe('[{ $match: { a: 1 } }, { $limit: 5 }]');
  });

  it('names the stage that is not valid', () => {
    expect(pipelineUpTo(stages)).toMatchObject({ ok: false, stageId: stages[3].id });
  });

  it('previews a stage that reads', () => {
    expect(previewPipeline(stages, stages[2].id)).toEqual(pipelineUpTo(stages, stages[2].id));
  });

  it.each([
    ['$out', '"x"', /\$out/],
    ['$merge', '{ into: "x" }', /\$merge/],
    ['$match', '{ $where: "true" }', /JavaScript/],
    ['$facet', '{ a: [{ $group: { _id: 1, x: { $accumulator: {} } } }] }', /JavaScript/],
    ['$lookup', '{ from: "b", pipeline: [{ $match: { $expr: { $function: {} } } }] }', /JavaScript/]
  ])('never previews %s %s, nor a stage after it', (operator, body, message) => {
    const list = [stage('$limit', '1'), stage(operator, body), stage('$skip', '1')];
    expect(previewPipeline(list, list[0].id).ok).toBe(true);
    for (const { id } of list.slice(1)) {
      expect(previewPipeline(list, id)).toMatchObject({
        ok: false,
        message: expect.stringMatching(message)
      });
    }
  });

  it('previews past a disabled $out, but not the disabled stage itself', () => {
    const list = [stage('$out', '"x"', { enabled: false }), stage('$limit', '1')];
    expect(previewPipeline(list, list[1].id).ok).toBe(true);
    expect(previewPipeline(list, list[0].id).ok).toBe(false);
    expect(previewPipeline(list, 'gone').ok).toBe(false);
  });
});

describe('stages to text and back', () => {
  it('writes disabled stages as comments', () => {
    const text = writePipelineText([
      stage('$match', '{\n  a: 1\n}', { comment: 'only the new ones' }),
      stage('$sort', '{\n  a: 1\n}', { enabled: false }),
      stage('$limit', '5')
    ]);
    expect(text).toBe(
      [
        '[',
        '  // only the new ones',
        '  { $match: {',
        '    a: 1',
        '  } },',
        '  // { $sort: {',
        '  //   a: 1',
        '  // } },',
        '  { $limit: 5 }',
        ']'
      ].join('\n')
    );
  });

  it.each<[string, PipelineStage[]]>([
    ['nothing', []],
    ['starter bodies', ALL_STAGES.map(name => stage(name, starterBody(name)))],
    [
      'starter bodies, all disabled',
      ALL_STAGES.map(name => stage(name, starterBody(name), { enabled: false }))
    ],
    [
      'brackets, quotes and slashes in values',
      [
        stage('$match', '{ a: "}]) // \\" /* ", b: /[/"]\\/{/i, c: \'it"s\' }'),
        stage('$match', '{ a: "*/ }", b: /x]/ }', { enabled: false }),
        stage('$limit', '1')
      ]
    ],
    [
      'comments in and above a body',
      [
        stage('$match', '{\n  // { $limit: 1 }\n  a: 1 /* } */\n}', { comment: 'one\n\ntwo' }),
        stage('$limit', '5 // five', { enabled: false, comment: 'three' }),
        stage('$skip', '5 // five'),
        stage('$count', '"n"', { enabled: false })
      ]
    ],
    [
      'bodies that are not valid',
      [
        stage('$match', '{ a: [1 '.trim()),
        stage('$sort', ''),
        stage('$group', '{ _id: "x', { enabled: false }),
        stage('$limit', '5'),
        stage('$project', '{ a: 1 } }'),
        stage('$skip', '1')
      ]
    ],
    [
      'blank lines',
      [stage('$match', '{\n\n  a: 1\n}'), stage('$set', '{\n\n}', { enabled: false })]
    ]
  ])('keeps %s', (_name, stages) => {
    const result = read(writePipelineText(stages));
    expect(withoutIds(result.stages)).toEqual(withoutIds(stages));
    expect(writePipelineText(result.stages)).toBe(writePipelineText(stages));
  });

  it('means the same to the script parser', () => {
    const stages = [
      stage('$match', '{ a: /[/]/, b: "//" }', { comment: 'x' }),
      stage('$out', '"a\u2028, { $out: 1 }"', { enabled: false }),
      stage('$limit', '5 // five'),
      stage('$skip', '1', { enabled: false })
    ];
    const parsed = parseMongoScript(`db.c.aggregate(${writePipelineText(stages)})`);
    const command = parsed.ok ? parsed.statements[0].command : undefined;
    const expected = pipelineUpTo(stages);
    expect(command?.kind === 'aggregate' && command.pipeline).toEqual(
      expected.ok && expected.pipeline
    );
  });
});

describe('text edited by hand', () => {
  it.each(['\u2028', '\u2029'])('reads a stage after %j, which ends a comment', end => {
    const { stages } = read(`[{ $limit: 5 }, // note${end}{ $skip: 1 }]`);
    expect(stages.map(({ operator }) => operator)).toEqual(['$limit', '$skip']);
  });

  it('reads other layouts', () => {
    const { stages, problems } = read(`[{"$match":{a:1}},{ '$limit' : 5, },
      {
        $group: {
          _id: "$a"
        }
      },
    ];`);
    expect(problems).toEqual([]);
    expect(summary(stages)).toEqual(['$match {a:1}', '$limit 5', '$group {\n  _id: "$a"\n}']);
  });

  it('reads stages commented out in other ways', () => {
    const { stages } = read(`[
      /* { $match: {} }, */
      //{ $limit: 1 }
      { $skip: 1 }, // { $limit: 2 }
      // {
      //   $sort: { a: 1 }
      // }
    ]`);
    expect(summary(stages)).toEqual([
      'off $match {}',
      'off $limit 1',
      '$skip 1',
      'off $limit 2',
      'off $sort { a: 1 }'
    ]);
  });

  it('loses no comment', () => {
    const { stages } = read(`// top
      [ // first
        { /* inside */ $match: {} }, // beside
        // below
      ] // end`);
    expect(stages).toHaveLength(1);
    expect(stages[0].comment?.split('\n').sort()).toEqual(
      ['top', 'first', 'inside', 'beside', 'below', 'end'].sort()
    );
  });

  it('keeps the other stages when one is broken, and says where', () => {
    const text = `[
  { $match: { a: 1 },
  { $lookup: {
    pipeline: [
      { $match: { b: (1 } }
    ]
  } },
  { $sort: { a: "x } },
  // { $skip: 1 },
  { $limit: 5 }
]`;
    const { stages, problems } = read(text);
    expect(stages.map(({ operator }) => operator)).toEqual([
      '$match',
      '$lookup',
      '$sort',
      '$skip',
      '$limit'
    ]);
    expect(problems.map(({ stageId, line }) => [stageId, line])).toEqual([
      ['new1', 2],
      ['new2', 5],
      ['new3', 8]
    ]);
    for (const problem of problems) {
      expect(problem.start).toBeLessThanOrEqual(problem.end);
      expect(problem.end).toBeLessThanOrEqual(text.length);
    }
  });

  it.each([
    ['[{ $limit: 5 }', /"\]" is missing/, 1],
    ['[{ $limit: 5 ', /"}" is missing/, 1],
    ['[{ $limit: 5 } { $skip: 1 }]', /comma is missing/, 2],
    ['[, { $limit: 5 }]', /missing before this comma/, 1],
    ['[{ $limit: 5 }].x', /Only the list/, 1],
    ['[{ limit: 5 }]', /one operator/, 1],
    ['[5]', /one operator/, 1],
    ['[{ $limit: 5, $skip: 1 }]', /one operator/, 1]
  ])('%s has a problem', (text, message, count) => {
    const { stages, problems } = read(text);
    expect(problems.some(problem => message.test(problem.message))).toBe(true);
    expect(stages).toHaveLength(count);
  });

  it.each(['', '{ $match: {} }', 'db.a.find()', '// []'])('%j is no pipeline', text => {
    expect(readPipelineText(text, [], ids()).ok).toBe(false);
  });

  it('refuses more stages than the server takes, enabled or not', () => {
    for (const line of ['{ $limit: 1 },\n', '// { $limit: 1 },\n']) {
      expect(readPipelineText(`[${line.repeat(1000)}]`, [], ids()).ok).toBe(true);
      expect(readPipelineText(`[${line.repeat(1001)}]`, [], ids()).ok).toBe(false);
    }
  });

  it('ends on any prefix of a text', () => {
    const text = writePipelineText([
      stage('$match', '{ a: "x", b: /[/]/ }', { comment: 'x' }),
      stage('$sort', '{\n  a: 1\n}', { enabled: false }),
      stage('$limit', '5 /* five */')
    ]);
    for (let length = 0; length <= text.length; length++) {
      expect(() => readPipelineText(text.slice(0, length), [], ids())).not.toThrow();
    }
  });
});

describe('stable ids', () => {
  const previous = [
    stage('$match', '{ a: 1 }', { id: 'm1' }),
    stage('$match', '{ b: 1 }', { id: 'm2' }),
    stage('$sort', '{ a: 1 }', { id: 's' })
  ];
  const idsAfter = (...stages: PipelineStage[]) =>
    read(writePipelineText(stages), previous).stages.map(({ id }) => id);
  const [m1, m2, s] = previous;

  it('stay when a stage is edited, moved, turned off, added or removed', () => {
    expect(idsAfter({ ...m1, body: '{ a: 2 }' }, m2, s)).toEqual(['m1', 'm2', 's']);
    expect(idsAfter(s, m2, m1)).toEqual(['s', 'm2', 'm1']);
    expect(idsAfter(m1, { ...m2, enabled: false }, s)).toEqual(['m1', 'm2', 's']);
    expect(idsAfter(m1, stage('$limit', '1'), m2, s)).toEqual(['m1', 'new1', 'm2', 's']);
    expect(idsAfter(m2, s)).toEqual(['m2', 's']);
  });

  it('stay when the operator is replaced in place', () => {
    expect(idsAfter(m1, { ...m2, operator: '$set' }, s)).toEqual(['m1', 'm2', 's']);
  });
});

describe('the stages of Search', () => {
  const match = stage('$match', '{}');
  const search = stage('$search', '{ exists: { path: "a" } }');

  it('are offered only where the server has them and nothing comes before', () => {
    const offered = (...args: Parameters<typeof offeredStages>) =>
      offeredStages(...args).filter(name => /search/i.test(name));
    expect(offered([], true)).toEqual(['$search', '$searchMeta', '$vectorSearch']);
    expect(offered([{ ...match, enabled: false }], true)).toHaveLength(3);
    expect(offered([match], true)).toEqual([]);
    expect(offered([], false)).toEqual([]);
  });

  it('keep a pipeline from running when they come later', () => {
    expect(placeProblem([match, search], 1)).toBe('$search can only be the first stage');
    expect(pipelineUpTo([match, search])).toMatchObject({ ok: false, stageId: search.id });
    expect(previewPipeline([match, search], search.id)).toMatchObject({ ok: false });
    for (const stages of [
      [search, match],
      [{ ...match, enabled: false }, search],
      [match, { ...search, enabled: false }]
    ]) {
      expect(pipelineUpTo(stages).ok).toBe(true);
    }
  });

  it('are previewed', () => {
    expect(previewPipeline([search, match], match.id).ok).toBe(true);
  });
});
