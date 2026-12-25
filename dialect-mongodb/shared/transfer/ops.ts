// ──────────────────────────────────────────────
// The jobs and dialect ops of import and export, and the checks main runs on what the window asks for.
// Documents cross as canonical EJSON, as in `../ops.ts`.
// ──────────────────────────────────────────────

import {
  invalidMongoRequest,
  optionalText,
  parseCollectionTarget,
  requestBoolean,
  requestList,
  requestRecord,
  requestText,
  type MongoCollectionTarget
} from '../ops';
import { CSV_TYPES, EMPTY_CELLS, type CsvColumn, type EmptyCells } from './csvColumns';
import { CSV_DELIMITERS } from './csvText';

// ── Export ──

export type MongoExportSource =
  | {
      readonly kind: 'find';
      readonly filterEjson?: string;
      readonly projectionEjson?: string;
      readonly sortEjson?: string;
      readonly collationEjson?: string;
    }
  | { readonly kind: 'aggregate'; readonly pipelineEjson: string };

export interface MongoExportQuery extends MongoCollectionTarget {
  readonly source: MongoExportSource;
}

export type MongoExportFormat =
  | { readonly kind: 'lines' | 'array'; readonly isRelaxed: boolean }
  | {
      readonly kind: 'csv';
      /** Dotted paths, in the order of the columns. */
      readonly fields: readonly string[];
      readonly delimiter: string;
      readonly hasHeader: boolean;
    };

export interface MongoExportRequest extends MongoExportQuery {
  readonly filePath: string;
  readonly format: MongoExportFormat;
}

export interface MongoExportProgress {
  readonly documents: number;
  readonly bytes: number;
}

export interface MongoExportResult extends MongoExportProgress {
  /** Only a finished export leaves a file. */
  readonly outcome: 'finished' | 'stopped' | 'failed';
  readonly message?: string;
  /** Here, and not in the job's live messages: one that is sent just before the end may arrive after it. */
  readonly warnings?: readonly string[];
}

export interface MongoExportBatch {
  readonly documentEjsons: readonly string[];
  readonly isLast: boolean;
}

// ── Import ──

/** `lines`: one document on each line. `objects`: one after the other, each over any number of lines. */
const JSON_FILE_FORMATS = ['lines', 'objects', 'array'] as const;
export type JsonFileFormat = (typeof JSON_FILE_FORMATS)[number];

export type MongoFileLayout =
  | { readonly kind: JsonFileFormat }
  | {
      readonly kind: 'csv';
      readonly delimiter: string;
      readonly hasHeader: boolean;
      /** One per cell of a record. */
      readonly columns: readonly CsvColumn[];
      readonly emptyCells: EmptyCells;
      /** Takes away the apostrophe that an export puts in front of a formula. */
      readonly isUnguarding: boolean;
    };

export type MongoFileFormat = MongoFileLayout['kind'];

/** What happens to a document whose `_id` is there already. */
export const EXISTING_ID_RULES = ['report', 'skip', 'replace'] as const;
export type ExistingIdRule = (typeof EXISTING_ID_RULES)[number];

export interface MongoImportRequest extends MongoCollectionTarget {
  readonly filePath: string;
  readonly layout: MongoFileLayout;
  readonly existingIds: ExistingIdRule;
  /** Whether the user meant to make a new collection; the job refuses when that is not how it is. */
  readonly isNewCollection: boolean;
}

export interface RejectedDocument {
  /** Where the document starts in the file. */
  readonly line: number;
  /** Which document of the file, counted from 1, where several can start on one line. */
  readonly place?: number;
  readonly reason: string;
}

export interface MongoImportCounts {
  readonly written: number;
  readonly skipped: number;
  readonly rejected: number;
  /** Sent, but the server never said what became of them. */
  readonly unconfirmed: number;
}

export interface MongoImportProgress extends MongoImportCounts {
  readonly bytesRead: number;
  readonly totalBytes: number;
}

export interface MongoImportResult extends MongoImportCounts {
  readonly outcome: 'finished' | 'stopped' | 'failed';
  readonly message?: string;
  /** The first ones, at most `MAX_LISTED_REJECTIONS`. */
  readonly rejections: readonly RejectedDocument[];
  /** The lines the unconfirmed documents are from. */
  readonly unconfirmedLines?: { readonly from: number; readonly to: number };
  /** Here, and not in the job's live messages: one that is sent just before the end may arrive after it. */
  readonly warnings?: readonly string[];
}

export const MAX_LISTED_REJECTIONS = 100_000;

/** The format as the user changed it; absent for a file just chosen, which is then looked at. */
export interface MongoImportPreviewRequest {
  readonly filePath: string;
  readonly format?: MongoFileFormat;
  readonly delimiter?: string;
  readonly hasHeader?: boolean;
}

export type PreviewRecord =
  | { readonly line: number; readonly text: string }
  | { readonly line: number; readonly problem: string };

export interface PreviewField {
  readonly path: string;
  /** `int (98), string (2)`. */
  readonly types: string;
}

export interface MongoImportPreview {
  readonly totalBytes: number;
  readonly format: MongoFileFormat;
  readonly records: readonly PreviewRecord[];
  /** Of the documents of a lines or array file. */
  readonly fields: readonly PreviewField[];
  readonly csv?: {
    readonly delimiter: string;
    readonly hasHeader: boolean;
    readonly columns: readonly CsvColumn[];
    /** Whether a cell of the sample has the apostrophe that an export puts in front of a formula. */
    readonly hasGuards: boolean;
    /** The first cells of each column, as they are in the file. */
    readonly rows: readonly (readonly string[])[];
  };
  /** Why nothing after the records shown can be read. */
  readonly problem?: string;
}

export interface MongoImportCheckRequest extends MongoCollectionTarget {
  readonly existingIds: ExistingIdRule;
  readonly isNewCollection: boolean;
}

export interface MongoImportBatchRequest extends MongoCollectionTarget {
  readonly documentEjsons: readonly string[];
  readonly existingIds: ExistingIdRule;
}

export interface MongoImportProblem {
  /** Place in the batch. */
  readonly at: number;
  readonly kind: 'rejected' | 'unconfirmed';
  readonly message: string;
}

export interface MongoImportBatchResult {
  readonly written: number;
  readonly skipped: number;
  readonly problems: readonly MongoImportProblem[];
}

declare module '@host/shared/dialects/ops' {
  interface DialectOps {
    /** A few documents of what an export would write, to choose the CSV fields from. */
    'mongo.exportSample': { req: MongoExportQuery; res: { documentEjsons: readonly string[] } };
    'mongo.exportOpen': { req: MongoExportQuery; res: { exportId: string } };
    'mongo.exportNext': { req: { exportId: string }; res: MongoExportBatch };
    'mongo.exportClose': { req: { exportId: string }; res: void };
    /** Throws when the collection cannot be imported into. */
    'mongo.importCheck': { req: MongoImportCheckRequest; res: void };
    'mongo.importBatch': { req: MongoImportBatchRequest; res: MongoImportBatchResult };
  }
  interface DialectJobs {
    'mongo.export': {
      req: MongoExportRequest;
      res: MongoExportResult;
      progress: MongoExportProgress;
    };
    'mongo.import': {
      req: MongoImportRequest;
      res: MongoImportResult;
      progress: MongoImportProgress;
    };
    'mongo.importPreview': {
      req: MongoImportPreviewRequest;
      res: MongoImportPreview;
      progress: never;
    };
  }
}

// ── Checks in main ──

const MAX_FILE_PATH = 32_768;
export const MAX_CSV_FIELDS = 10_000;

function oneOf<T extends string>(value: unknown, known: readonly T[], what: string): T {
  const found = known.find(name => name === value);
  if (found === undefined) throw invalidMongoRequest(`${what} is of no known kind`);
  return found;
}

function requestFilePath(value: unknown): string {
  const path = requestText(value, 'filePath', MAX_FILE_PATH);
  if (path === '' || path.includes('\0')) throw invalidMongoRequest('filePath is not a path');
  return path;
}

function parseSource(value: unknown): MongoExportSource {
  const r = requestRecord(value, 'source');
  if (r.kind === 'aggregate') {
    return { kind: 'aggregate', pipelineEjson: requestText(r.pipelineEjson, 'pipelineEjson') };
  }
  if (r.kind !== 'find') throw invalidMongoRequest('source is of no known kind');
  return {
    kind: 'find',
    filterEjson: optionalText(r.filterEjson, 'filterEjson'),
    projectionEjson: optionalText(r.projectionEjson, 'projectionEjson'),
    sortEjson: optionalText(r.sortEjson, 'sortEjson'),
    collationEjson: optionalText(r.collationEjson, 'collationEjson')
  };
}

export function parseExportQuery(value: unknown): MongoExportQuery {
  const r = requestRecord(value);
  return { ...parseCollectionTarget(r), source: parseSource(r.source) };
}

function parseExportFormat(value: unknown): MongoExportFormat {
  const r = requestRecord(value, 'format');
  if (r.kind === 'lines' || r.kind === 'array') {
    return { kind: r.kind, isRelaxed: requestBoolean(r.isRelaxed, 'isRelaxed') };
  }
  if (r.kind !== 'csv') throw invalidMongoRequest('format is of no known kind');
  const fields = requestList(r.fields, 'fields', MAX_CSV_FIELDS, field =>
    requestText(field, 'a field')
  );
  if (fields.length === 0) throw invalidMongoRequest('a CSV file needs at least one field');
  return {
    kind: 'csv',
    fields,
    delimiter: oneOf(r.delimiter, CSV_DELIMITERS, 'delimiter'),
    hasHeader: requestBoolean(r.hasHeader, 'hasHeader')
  };
}

function parseExport(value: unknown): MongoExportRequest {
  const r = requestRecord(value);
  return {
    ...parseExportQuery(r),
    filePath: requestFilePath(r.filePath),
    format: parseExportFormat(r.format)
  };
}

function parseColumn(value: unknown): CsvColumn {
  const r = requestRecord(value, 'a column');
  return { name: requestText(r.name, 'name'), type: oneOf(r.type, CSV_TYPES, 'a column type') };
}

function parseLayout(value: unknown): MongoFileLayout {
  const r = requestRecord(value, 'layout');
  if (r.kind !== 'csv') return { kind: oneOf(r.kind, JSON_FILE_FORMATS, 'layout') };
  return {
    kind: 'csv',
    delimiter: oneOf(r.delimiter, CSV_DELIMITERS, 'delimiter'),
    hasHeader: requestBoolean(r.hasHeader, 'hasHeader'),
    columns: requestList(r.columns, 'columns', MAX_CSV_FIELDS, parseColumn),
    emptyCells: oneOf(r.emptyCells, EMPTY_CELLS, 'emptyCells'),
    isUnguarding: requestBoolean(r.isUnguarding, 'isUnguarding')
  };
}

function parseImport(value: unknown): MongoImportRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    filePath: requestFilePath(r.filePath),
    layout: parseLayout(r.layout),
    existingIds: oneOf(r.existingIds, EXISTING_ID_RULES, 'existingIds'),
    isNewCollection: requestBoolean(r.isNewCollection, 'isNewCollection')
  };
}

function parseImportPreview(value: unknown): MongoImportPreviewRequest {
  const r = requestRecord(value);
  return {
    filePath: requestFilePath(r.filePath),
    ...(r.format !== undefined && {
      format: oneOf(r.format, [...JSON_FILE_FORMATS, 'csv'] as const, 'format')
    }),
    ...(r.delimiter !== undefined && {
      delimiter: oneOf(r.delimiter, CSV_DELIMITERS, 'delimiter')
    }),
    ...(r.hasHeader !== undefined && { hasHeader: requestBoolean(r.hasHeader, 'hasHeader') })
  };
}

/** Every job the window may start through `mongodb:start-job`, with its check. */
export const MONGO_JOB_PARSERS = {
  'mongo.export': parseExport,
  'mongo.import': parseImport,
  'mongo.importPreview': parseImportPreview
} as const;

export type MongoJobId = keyof typeof MONGO_JOB_PARSERS;

export function isMongoJobId(value: unknown): value is MongoJobId {
  return typeof value === 'string' && Object.hasOwn(MONGO_JOB_PARSERS, value);
}
