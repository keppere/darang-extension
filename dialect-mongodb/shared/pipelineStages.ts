// ──────────────────────────────────────────────
// pipelineStages.ts: an aggregation pipeline as the list of stages the pipeline builder shows as cards. A card keeps the
// text of its body, also while that is not valid yet. `pipelineText.ts` keeps the list in step with the text view.
// ──────────────────────────────────────────────

import { getLineInfo } from 'acorn';
import { guardMongoCommand } from './mongoGuard';
import { parseMongoScript, type MongoScriptProblem } from './mongoScript';
import { mongoArray, mongoObject, type MongoArray, type MongoValue } from './mongoValue';

export interface PipelineStage {
  readonly id: string;
  /** Such as `$match`; empty for an array item that is no stage, whose whole text is then the body. */
  readonly operator: string;
  /** Shell syntax as the user typed it. */
  readonly body: string;
  readonly enabled: boolean;
  /** The comment above the stage, without its slashes. */
  readonly comment?: string;
}

export type StageBodyResult =
  | { readonly ok: true; readonly value: MongoValue }
  | { readonly ok: false; readonly problem: MongoScriptProblem };

export type PipelineResult =
  | { readonly ok: true; readonly pipeline: MongoArray }
  | { readonly ok: false; readonly stageId: string; readonly message: string };

const OPERATOR_RE = /^\$\w+$/;

/** The body is read inside a statement, so the script parser stays the only reader of shell syntax. */
const BODY_PREFIX = 'db.c.aggregate([{ $stage: ';
/** On its own line, since a body may end in a comment. */
const BODY_SUFFIX = '\n}])';

/** The problem's position counts from the start of the body. */
export function readStageBody(body: string): StageBodyResult {
  const result = parseMongoScript(`${BODY_PREFIX}${body}${BODY_SUFFIX}`);
  if (!result.ok) {
    const inBody = (offset: number) =>
      Math.min(Math.max(offset - BODY_PREFIX.length, 0), body.length);
    const { message, start, end } = result.error;
    return { ok: false, problem: problemAt(body, message, inBody(start), inBody(end)) };
  }
  // Text such as `1 }, { $out: "x"` closes the statement's brackets itself and brings more than one value.
  const command = result.statements.length === 1 ? result.statements[0].command : undefined;
  if (command?.kind === 'aggregate' && command.options.entries.length === 0) {
    const [stage, ...others] = command.pipeline.items;
    if (others.length === 0 && stage?.kind === 'object' && stage.entries.length === 1) {
      return { ok: true, value: stage.entries[0][1] };
    }
  }
  const message = 'A stage has one operator with one value';
  return { ok: false, problem: problemAt(body, message, 0, body.length) };
}

export function problemAt(
  text: string,
  message: string,
  start: number,
  end: number
): MongoScriptProblem {
  const { line, column } = getLineInfo(text, start);
  return { message, start, end, line, column: column + 1 };
}

/** What is wrong with a stage, at a position in its body. */
export function stageProblem(stage: PipelineStage): MongoScriptProblem | undefined {
  if (!OPERATOR_RE.test(stage.operator)) {
    const message = 'A stage is an object with one operator, as in { $match: { … } }';
    return problemAt(stage.body, message, 0, stage.body.length);
  }
  const result = readStageBody(stage.body);
  return result.ok ? undefined : result.problem;
}

/** The enabled stages, up to and including `lastStageId` when it is given. */
export function pipelineUpTo(
  stages: readonly PipelineStage[],
  lastStageId?: string
): PipelineResult {
  const items: MongoValue[] = [];
  for (const stage of stages) {
    if (stage.enabled) {
      const problem = stageProblem(stage);
      if (problem) return { ok: false, stageId: stage.id, message: problem.message };
      const result = readStageBody(stage.body);
      if (result.ok) items.push(mongoObject([[stage.operator, result.value]]));
    }
    if (stage.id === lastStageId) break;
  }
  return { ok: true, pipeline: mongoArray(items) };
}

/** The pipeline that shows what a stage gives, or why it must not run: it would write or run JavaScript on the server. */
export function previewPipeline(stages: readonly PipelineStage[], stageId: string): PipelineResult {
  const target = stages.find(stage => stage.id === stageId);
  if (!target?.enabled) return { ok: false, stageId, message: 'The stage is turned off' };
  const result = pipelineUpTo(stages, stageId);
  if (!result.ok) return result;
  const verdict = guardMongoCommand({
    kind: 'aggregate',
    collection: '',
    pipeline: result.pipeline,
    options: mongoObject()
  });
  if (verdict.readOnlyRefusal === undefined) return result;
  const message = `A preview does not run this pipeline. ${verdict.refusal ?? verdict.confirm.join(' ')}`;
  return { ok: false, stageId, message };
}

/** What a new stage starts with. Every body is valid, so adding a stage never breaks the pipeline's text. */
const STARTER_BODIES: ReadonlyMap<string, string> = new Map([
  ['$addFields', '{\n  newField: "$field"\n}'],
  ['$bucket', '{\n  groupBy: "$field",\n  boundaries: [0, 10, 100],\n  default: "other"\n}'],
  ['$bucketAuto', '{\n  groupBy: "$field",\n  buckets: 5\n}'],
  ['$count', '"count"'],
  ['$facet', '{\n  first: [{ $limit: 5 }],\n  total: [{ $count: "count" }]\n}'],
  ['$group', '{\n  _id: "$field",\n  count: { $sum: 1 }\n}'],
  ['$limit', '20'],
  [
    '$lookup',
    '{\n  from: "collection",\n  localField: "field",\n  foreignField: "_id",\n  as: "joined"\n}'
  ],
  ['$match', '{}'],
  ['$merge', '{\n  into: "collection"\n}'],
  ['$out', '"collection"'],
  ['$project', '{\n  field: 1\n}'],
  ['$replaceRoot', '{\n  newRoot: "$field"\n}'],
  ['$sample', '{ size: 20 }'],
  ['$set', '{\n  newField: "$field"\n}'],
  [
    '$setWindowFields',
    '{\n  partitionBy: "$field",\n  sortBy: { _id: 1 },\n  output: {\n    position: { $documentNumber: {} }\n  }\n}'
  ],
  ['$skip', '20'],
  ['$sort', '{ _id: -1 }'],
  ['$sortByCount', '"$field"'],
  ['$unionWith', '{\n  coll: "collection",\n  pipeline: []\n}'],
  ['$unset', '"field"'],
  ['$unwind', '{\n  path: "$field",\n  preserveNullAndEmptyArrays: true\n}']
]);

/** The stages with a starter body, for the "add stage" list. */
export const COMMON_STAGES: readonly string[] = [...STARTER_BODIES.keys()];

export function starterBody(operator: string): string {
  return STARTER_BODIES.get(operator) ?? '{}';
}
