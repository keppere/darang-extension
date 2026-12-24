// ──────────────────────────────────────────────
// collectionForm.ts: the state of the New Collection dialog, and the collection it describes.
// ──────────────────────────────────────────────

import { readStoredPipeline, readWholeNumber } from './formText';
import { MAX_EXPIRE_SECONDS } from './indexOps';
import {
  MAX_CAPPED_DOCUMENTS,
  type MongoCollectionDefinition,
  type TimeSeriesGranularity
} from './schemaOps';

const MB = 1024 * 1024;
const MAX_CAPPED_MB = Number.MAX_SAFE_INTEGER / MB;

export type CollectionKind = MongoCollectionDefinition['kind'];

export interface CollectionFormTexts {
  readonly name: string;
  readonly sizeMb: string;
  readonly maxDocuments: string;
  readonly timeField: string;
  readonly metaField: string;
  readonly expireAfter: string;
  readonly source: string;
  readonly pipeline: string;
}

export interface CollectionForm extends CollectionFormTexts {
  readonly kind: CollectionKind;
  /** Undefined leaves it to the server. */
  readonly granularity?: TimeSeriesGranularity;
}

export type CollectionFormAction =
  | { readonly type: 'setKind'; readonly kind: CollectionKind }
  | { readonly type: 'setGranularity'; readonly granularity?: TimeSeriesGranularity }
  | { readonly type: 'setText'; readonly field: keyof CollectionFormTexts; readonly text: string };

export const EMPTY_COLLECTION_FORM: CollectionForm = {
  kind: 'plain',
  name: '',
  sizeMb: '',
  maxDocuments: '',
  timeField: '',
  metaField: '',
  expireAfter: '',
  source: '',
  pipeline: ''
};

export function collectionFormReducer(
  form: CollectionForm,
  action: CollectionFormAction
): CollectionForm {
  switch (action.type) {
    case 'setKind':
      return { ...form, kind: action.kind };
    case 'setGranularity':
      return { ...form, granularity: action.granularity };
    case 'setText':
      return { ...form, [action.field]: action.text };
    default:
      return action satisfies never;
  }
}

export type CollectionFormProblems = Partial<Record<keyof CollectionFormTexts, string>>;

export type CollectionFormResult =
  | {
      readonly ok: true;
      readonly collection: string;
      readonly definition: MongoCollectionDefinition;
    }
  | { readonly ok: false; readonly problems: CollectionFormProblems };

function nameProblem(name: string): string | undefined {
  if (name === '') return 'Give it a name';
  if (name.startsWith('system.')) return 'Names that start with "system." are the server\'s own';
  return name.includes('$') || name.includes('\0') ? 'A name cannot have a $ in it' : undefined;
}

/** The definition, unless a field of this kind has a problem; the fields of the other kinds do not count. */
function readDefinition(
  form: CollectionForm,
  problems: CollectionFormProblems
): MongoCollectionDefinition | undefined {
  switch (form.kind) {
    case 'plain':
      return { kind: 'plain' };
    case 'capped': {
      const size = readWholeNumber(form.sizeMb, 1, Math.floor(MAX_CAPPED_MB));
      const max = readWholeNumber(form.maxDocuments, 1, MAX_CAPPED_DOCUMENTS);
      if (!size.ok) problems.sizeMb = size.problem;
      else if (size.value === undefined) problems.sizeMb = 'Say how large it can grow';
      if (!max.ok) problems.maxDocuments = max.problem;
      if (!size.ok || size.value === undefined || !max.ok) return undefined;
      return {
        kind: 'capped',
        sizeBytes: size.value * MB,
        ...(max.value !== undefined && { maxDocuments: max.value })
      };
    }
    case 'timeseries': {
      const timeField = form.timeField.trim();
      const metaField = form.metaField.trim();
      const expiry = readWholeNumber(form.expireAfter, 0, MAX_EXPIRE_SECONDS);
      if (!timeField) problems.timeField = 'Name the field that holds the date';
      if (metaField && metaField === timeField) problems.metaField = 'Name another field';
      if (!expiry.ok) problems.expireAfter = expiry.problem;
      if (!expiry.ok) return undefined;
      return {
        kind: 'timeseries',
        timeField,
        ...(metaField && { metaField }),
        ...(form.granularity && { granularity: form.granularity }),
        ...(expiry.value !== undefined && { expireAfterSeconds: expiry.value })
      };
    }
    case 'view': {
      const source = form.source.trim();
      const pipeline = readStoredPipeline(form.pipeline);
      if (!source) problems.source = 'Name the collection or view it reads';
      if (!pipeline.ok) problems.pipeline = pipeline.problem;
      if (!pipeline.ok) return undefined;
      return { kind: 'view', source, pipelineEjson: pipeline.value ?? '[]' };
    }
    default:
      return form.kind satisfies never;
  }
}

export function readCollectionForm(form: CollectionForm): CollectionFormResult {
  const collection = form.name.trim();
  const wrongName = nameProblem(collection);
  const problems: CollectionFormProblems = wrongName ? { name: wrongName } : {};
  const definition = readDefinition(form, problems);
  if (!definition || Object.keys(problems).length > 0) return { ok: false, problems };
  return { ok: true, collection, definition };
}
