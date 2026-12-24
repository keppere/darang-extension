// ──────────────────────────────────────────────
// explainOps.ts: what `mongo.explain` takes and gives. A query is made from a parsed command and turned back into one in
// the worker, so that the guard judges what will run. Of a write only the filter is explained, as a `find`.
// ──────────────────────────────────────────────

import { readEjson, readEjsonObject, writeEjson } from './mongoEjson';
import { mongoError } from './mongoErrors';
import { writingStageIn } from './mongoGuard';
import {
  COMMAND_OPTIONS,
  type MongoCommand,
  type MongoCommandKind,
  type MongoExplainableCommand
} from './mongoScript';
import { mongoObject, type MongoArray, type MongoObject } from './mongoValue';

/** `queryPlanner` runs nothing. `executionStats` runs the query and counts what it did. */
export const EXPLAIN_MODES = ['queryPlanner', 'executionStats'] as const;
export type MongoExplainMode = (typeof EXPLAIN_MODES)[number];

/** The writes whose filter can be explained. */
export const FILTERED_WRITES = [
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete'
] as const satisfies readonly MongoCommandKind[];
export type MongoFilteredWrite = (typeof FILTERED_WRITES)[number];

interface FilteredQuery {
  readonly collection: string;
  readonly filterEjson: string;
  readonly optionsEjson: string;
}

export type MongoExplainedQuery =
  | (FilteredQuery & {
      readonly kind: 'find';
      /** The command this is the filter of; absent for a query of its own. */
      readonly filterOf?: MongoFilteredWrite;
    })
  | (FilteredQuery & { readonly kind: 'countDocuments' })
  | (FilteredQuery & { readonly kind: 'distinct'; readonly field: string })
  | {
      readonly kind: 'aggregate';
      /** Absent for a pipeline on the database, such as `$currentOp`. */
      readonly collection?: string;
      readonly pipelineEjson: string;
      readonly optionsEjson: string;
    };

export interface MongoExplainRequest {
  readonly database: string;
  readonly query: MongoExplainedQuery;
  readonly mode: MongoExplainMode;
  /** The user agreed to what running it does, such as JavaScript on the server. */
  readonly confirmed: boolean;
}

export interface MongoExplainResult {
  /** The server's whole answer. */
  readonly replyEjson: string;
}

// ── From a command ──

export type ExplainedQueryResult =
  | { readonly ok: true; readonly query: MongoExplainedQuery }
  | { readonly ok: false; readonly reason: string };

const WRITES: ReadonlySet<string> = new Set(FILTERED_WRITES);

function isFilteredWrite(
  command: MongoCommand
): command is Extract<MongoCommand, { filter: MongoObject; kind: MongoFilteredWrite }> {
  return WRITES.has(command.kind);
}

/** What of a write's options decides which documents its filter finds, and how. */
const FILTER_OPTIONS = ['sort', 'collation', 'hint'];

function optionsOf(options: MongoObject, names: readonly string[]): MongoObject {
  return mongoObject(options.entries.filter(([name]) => names.includes(name)));
}

export function explainedQuery(command: MongoCommand): ExplainedQueryResult {
  if (command.kind === 'explain') return explainedQuery(command.command);
  if (isFilteredWrite(command)) {
    const { collection, filter, options, kind: filterOf } = command;
    const query = findQuery(collection, filter, optionsOf(options, FILTER_OPTIONS));
    return { ok: true, query: { ...query, filterOf } };
  }
  switch (command.kind) {
    case 'find':
      return { ok: true, query: findQuery(command.collection, command.filter, command.options) };
    case 'findOne': {
      const limit = [['limit', { kind: 'int', text: '1' }]] as const;
      const options = mongoObject([...command.options.entries, ...limit]);
      return { ok: true, query: findQuery(command.collection, command.filter, options) };
    }
    case 'countDocuments': {
      const { kind, collection, filter, options } = command;
      return { ok: true, query: { kind, collection, ...textsOf(filter, options) } };
    }
    case 'distinct': {
      const { kind, collection, field, filter, options } = command;
      return { ok: true, query: { kind, collection, field, ...textsOf(filter, options) } };
    }
    case 'aggregate': {
      const { kind, collection, pipeline, options } = command;
      const query = {
        kind,
        ...(collection !== undefined && { collection }),
        pipelineEjson: writeEjson(pipeline),
        optionsEjson: writeEjson(options)
      };
      return { ok: true, query };
    }
    case 'runCommand':
    case 'adminCommand':
      return {
        ok: false,
        reason: `Write the query with its own method, such as db.orders.find(…), to explain it: ${command.kind} cannot be.`
      };
    default:
      return {
        ok: false,
        reason: `${command.kind} searches for nothing, so it has no query plan.`
      };
  }
}

function textsOf(filter: MongoObject, options: MongoObject) {
  return { filterEjson: writeEjson(filter), optionsEjson: writeEjson(options) };
}

export function findQuery(
  collection: string,
  filter: MongoObject,
  options: MongoObject
): Extract<MongoExplainedQuery, { kind: 'find' }> {
  return { kind: 'find', collection, ...textsOf(filter, options) };
}

// ── Back to a command ──

export function explainedCommand(query: MongoExplainedQuery): MongoExplainableCommand {
  const options = readOptions(query);
  if (query.kind === 'aggregate') {
    const { kind, collection } = query;
    const pipeline = readPipeline(query.pipelineEjson);
    return { kind, ...(collection !== undefined && { collection }), pipeline, options };
  }
  const { collection } = query;
  const filter = readEjsonObject(query.filterEjson);
  if (query.kind === 'distinct') {
    return { kind: query.kind, collection, field: query.field, filter, options };
  }
  return { kind: query.kind, collection, filter, options };
}

/** The driver knows more options than these, one of which writes. */
function readOptions({ kind, optionsEjson }: MongoExplainedQuery): MongoObject {
  const options = readEjsonObject(optionsEjson);
  const unknown = options.entries.find(([name]) => !Object.hasOwn(COMMAND_OPTIONS[kind], name));
  if (unknown) throw mongoError('MONGO_UNSUPPORTED', `${kind} has no option "${unknown[0]}".`);
  return options;
}

function readPipeline(ejson: string): MongoArray {
  const pipeline = readEjson(ejson);
  if (pipeline.kind === 'array') return pipeline;
  throw mongoError('MONGO_UNSUPPORTED', 'The pipeline must be a list of stages.');
}

// ── Never writing ──

/** Why this query can be planned but not run and measured; absent when it can. */
export function measureRefusal(query: MongoExplainedQuery): string | undefined {
  if (query.kind === 'find' && query.filterOf) {
    return `Only the plan is shown for the filter of ${query.filterOf}. Nothing is run or changed.`;
  }
  if (query.kind !== 'aggregate') return undefined;
  const stage = writingStageIn(readEjson(query.pipelineEjson));
  return (
    stage && `Only the plan is shown for a pipeline with ${stage}, so that nothing is written.`
  );
}
