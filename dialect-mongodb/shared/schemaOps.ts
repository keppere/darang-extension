// ──────────────────────────────────────────────
// schemaOps.ts: what the ops on a collection's schema and on collections themselves take and give, with the budgets of
// a schema analysis.
// ──────────────────────────────────────────────

import type { MongoCollectionTarget } from './ops';
import type { InferredSchema, PathChoices, PathExamples } from './schemaAnalyser';

/** `small` is what completion, the assistant and column lists ask for on their own; `full` is what the user asks for. */
export type SchemaBudgetName = 'small' | 'full';

export interface SchemaBudget {
  readonly documents: number;
  readonly bytes: number;
  readonly maxTimeMs: number;
}

const MB = 1024 * 1024;

export const SCHEMA_BUDGETS: Readonly<Record<SchemaBudgetName, SchemaBudget>> = {
  small: { documents: 100, bytes: 2 * MB, maxTimeMs: 5_000 },
  full: { documents: 1_000, bytes: 16 * MB, maxTimeMs: 5_000 }
};

/** On a collection up to this many times larger than the sample, `$sample` reads and sorts all of it. */
const SAMPLE_FACTOR = 20;

/** `total` is absent for a view, whose size is not known without running it. */
export function shouldSample(total: number | undefined, { documents }: SchemaBudget): boolean {
  return total !== undefined && total > SAMPLE_FACTOR * documents;
}

export interface MongoAnalyseSchemaRequest extends MongoCollectionTarget {
  readonly budget: SchemaBudgetName;
}

export interface MongoSchemaAnalysis {
  readonly schema: InferredSchema;
  readonly examples: readonly PathExamples[];
  /** Of a full analysis only. Document data like the examples. */
  readonly choices?: readonly PathChoices[];
  readonly budget: SchemaBudgetName;
  readonly source: 'sample' | 'first';
  /** The server's own estimate; absent when it has none, as for a view. */
  readonly total?: number;
  /** Which limit ended the reading before the number of documents did. */
  readonly cutBy?: 'size' | 'time';
  /** The fields of the collection's `$jsonSchema` validator are in the schema. */
  readonly hasValidator: boolean;
}

export const TIME_SERIES_GRANULARITIES = ['seconds', 'minutes', 'hours'] as const;
export type TimeSeriesGranularity = (typeof TIME_SERIES_GRANULARITIES)[number];

/** The server refuses a capped collection of 2^31 documents and more. */
export const MAX_CAPPED_DOCUMENTS = 2_147_483_647;

export type MongoCollectionDefinition =
  | { readonly kind: 'plain' }
  | { readonly kind: 'capped'; readonly sizeBytes: number; readonly maxDocuments?: number }
  | {
      readonly kind: 'timeseries';
      readonly timeField: string;
      readonly metaField?: string;
      readonly granularity?: TimeSeriesGranularity;
      readonly expireAfterSeconds?: number;
    }
  | { readonly kind: 'view'; readonly source: string; readonly pipelineEjson: string };

export interface MongoCreateCollectionRequest extends MongoCollectionTarget {
  readonly definition: MongoCollectionDefinition;
}

export interface MongoRenameCollectionRequest extends MongoCollectionTarget {
  readonly newName: string;
}

export interface MongoDone {
  readonly done: true;
}
