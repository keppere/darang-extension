// ──────────────────────────────────────────────
// exportState.ts: what the user chose in the export dialog, as a pure reducer, and the request made of it.
// ──────────────────────────────────────────────

import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import { pipelineUpTo, problemAt } from '@ext/dialect-mongodb/shared/pipelineStages';
import { readPipelineText } from '@ext/dialect-mongodb/shared/pipelineText';
import { csvColumnsProblem } from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import type { OfferedField } from '@ext/dialect-mongodb/shared/transfer/csvFields';
import type {
  MongoExportFormat,
  MongoExportSource
} from '@ext/dialect-mongodb/shared/transfer/ops';
import type { DocumentsQuery } from '../documents/documentsState';

export type ExportSourceChoice = 'all' | 'query' | 'pipeline';

export interface ChosenField {
  readonly path: string;
  readonly isChosen: boolean;
  /** The user typed its path; it stays when the fields are read again. */
  readonly isTyped?: boolean;
}

export interface ExportState {
  readonly source: ExportSourceChoice;
  readonly pipelineText: string;
  readonly format: MongoExportFormat['kind'];
  readonly isRelaxed: boolean;
  readonly fields: readonly ChosenField[];
  readonly delimiter: string;
  readonly hasHeader: boolean;
}

export type ExportAction =
  | { readonly type: 'setSource'; readonly source: ExportSourceChoice }
  | { readonly type: 'setPipeline'; readonly text: string }
  | { readonly type: 'setFormat'; readonly format: MongoExportFormat['kind'] }
  | { readonly type: 'setRelaxed'; readonly isRelaxed: boolean }
  | { readonly type: 'setDelimiter'; readonly delimiter: string }
  | { readonly type: 'setHeader'; readonly hasHeader: boolean }
  | { readonly type: 'fieldsRead'; readonly offered: readonly OfferedField[] }
  | { readonly type: 'chooseField'; readonly path: string; readonly isChosen: boolean }
  | { readonly type: 'chooseAll'; readonly isChosen: boolean }
  | { readonly type: 'addField'; readonly path: string };

export function hasQuery(query: DocumentsQuery | undefined): query is DocumentsQuery {
  return query !== undefined && Object.values(query).some(part => part !== undefined);
}

export function createExportState(query: DocumentsQuery | undefined): ExportState {
  return {
    source: hasQuery(query) ? 'query' : 'all',
    pipelineText: '[\n  { $match: {} }\n]',
    format: 'lines',
    isRelaxed: false,
    fields: [],
    delimiter: ',',
    hasHeader: true
  };
}

function mergeFields(
  known: readonly ChosenField[],
  offered: readonly OfferedField[]
): readonly ChosenField[] {
  const before = new Map(known.map(field => [field.path, field]));
  const paths = new Set(offered.map(({ path }) => path));
  return [
    ...offered.map(
      ({ path, isLeaf }): ChosenField => before.get(path) ?? { path, isChosen: isLeaf }
    ),
    ...known.filter(({ path, isTyped }) => isTyped && !paths.has(path))
  ];
}

function addField(fields: readonly ChosenField[], path: string): readonly ChosenField[] {
  if (path === '') return fields;
  if (fields.some(field => field.path === path)) {
    return fields.map(field => (field.path === path ? { ...field, isChosen: true } : field));
  }
  return [...fields, { path, isChosen: true, isTyped: true }];
}

export function exportReducer(state: ExportState, action: ExportAction): ExportState {
  switch (action.type) {
    case 'setSource':
      return { ...state, source: action.source };
    case 'setPipeline':
      return { ...state, pipelineText: action.text };
    case 'setFormat':
      return { ...state, format: action.format };
    case 'setRelaxed':
      return { ...state, isRelaxed: action.isRelaxed };
    case 'setDelimiter':
      return { ...state, delimiter: action.delimiter };
    case 'setHeader':
      return { ...state, hasHeader: action.hasHeader };
    case 'fieldsRead':
      return { ...state, fields: mergeFields(state.fields, action.offered) };
    case 'chooseField': {
      const { path, isChosen } = action;
      const fields = state.fields.map(field =>
        field.path === path ? { ...field, isChosen } : field
      );
      return { ...state, fields };
    }
    case 'chooseAll': {
      const { isChosen } = action;
      return { ...state, fields: state.fields.map(field => ({ ...field, isChosen })) };
    }
    case 'addField':
      return { ...state, fields: addField(state.fields, action.path) };
    default:
      return action satisfies never;
  }
}

export type ExportSourceResult =
  | { readonly ok: true; readonly source: MongoExportSource }
  | { readonly ok: false; readonly problem: MongoScriptProblem };

const WRITES: ReadonlySet<string> = new Set(['$out', '$merge']);

function pipelineSource(text: string): ExportSourceResult {
  let lastId = 0;
  const read = readPipelineText(text, [], () => String(++lastId));
  if (!read.ok) return read;
  if (read.problems.length > 0) return { ok: false, problem: read.problems[0] };
  const result = pipelineUpTo(read.stages);
  if (!result.ok) {
    const { message } = result;
    return { ok: false, problem: { message, start: 0, end: text.length, line: 1, column: 1 } };
  }
  const writing = read.stages.find(({ enabled, operator }) => enabled && WRITES.has(operator));
  if (writing) {
    const { operator } = writing;
    const start = Math.max(text.lastIndexOf(operator), 0);
    const message = `An export only reads. Take ${operator} out of the pipeline.`;
    return { ok: false, problem: problemAt(text, message, start, start + operator.length) };
  }
  return { ok: true, source: { kind: 'aggregate', pipelineEjson: writeEjson(result.pipeline) } };
}

export function exportSource(
  { source, pipelineText }: Pick<ExportState, 'source' | 'pipelineText'>,
  query: DocumentsQuery | undefined
): ExportSourceResult {
  switch (source) {
    case 'all':
      return { ok: true, source: { kind: 'find' } };
    case 'query':
      return { ok: true, source: { kind: 'find', ...query } };
    case 'pipeline':
      return pipelineSource(pipelineText);
    default:
      return source satisfies never;
  }
}

/** Why an import could not read the CSV file as it would be written; undefined when it can. */
export function readBackProblem(format: MongoExportFormat | undefined): string | undefined {
  if (format?.kind !== 'csv') return undefined;
  return csvColumnsProblem(format.fields.map(name => ({ name, type: 'string' })));
}

/** Undefined for a CSV file without a column. */
export function exportFormat(state: ExportState): MongoExportFormat | undefined {
  const { format, isRelaxed, delimiter, hasHeader } = state;
  if (format !== 'csv') return { kind: format, isRelaxed };
  const fields = state.fields.filter(({ isChosen }) => isChosen).map(({ path }) => path);
  return fields.length > 0 ? { kind: 'csv', fields, delimiter, hasHeader } : undefined;
}
