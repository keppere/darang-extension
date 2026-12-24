// ──────────────────────────────────────────────
// importState.ts: what the user chose in the import dialog, as a pure reducer, and the request made of it. Each look at
// the file has an id; an answer to an older one changes nothing.
// ──────────────────────────────────────────────

import {
  csvColumnsProblem,
  type CsvColumn,
  type EmptyCells
} from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import { serverPlaceRefusal } from '@ext/dialect-mongodb/shared/transfer/importTarget';
import type {
  ExistingIdRule,
  MongoFileFormat,
  MongoFileLayout,
  MongoImportPreview,
  MongoImportPreviewRequest,
  MongoImportRequest
} from '@ext/dialect-mongodb/shared/transfer/ops';

export interface PreviewLook extends MongoImportPreviewRequest {
  readonly id: number;
}

export interface ImportState {
  /** The last look at the file; absent until one is chosen. */
  readonly look?: PreviewLook;
  readonly isReading: boolean;
  readonly preview?: MongoImportPreview;
  readonly previewFailure?: string;
  /** Of a CSV file, as the user changed them. */
  readonly columns: readonly CsvColumn[];
  readonly emptyCells: EmptyCells;
  readonly isUnguarding: boolean;
  readonly isNewCollection: boolean;
  readonly collection: string;
  readonly existingIds: ExistingIdRule;
}

export type ImportAction =
  | { readonly type: 'chooseFile'; readonly filePath: string }
  | { readonly type: 'setFormat'; readonly format: MongoFileFormat }
  | { readonly type: 'setDelimiter'; readonly delimiter: string }
  | { readonly type: 'setHeader'; readonly hasHeader: boolean }
  | { readonly type: 'previewRead'; readonly id: number; readonly preview: MongoImportPreview }
  | { readonly type: 'previewFailed'; readonly id: number; readonly message: string }
  | { readonly type: 'setColumn'; readonly at: number; readonly column: CsvColumn }
  | { readonly type: 'setEmptyCells'; readonly emptyCells: EmptyCells }
  | { readonly type: 'setUnguarding'; readonly isUnguarding: boolean }
  | { readonly type: 'setIsNew'; readonly isNewCollection: boolean }
  | { readonly type: 'setCollection'; readonly collection: string }
  | { readonly type: 'setExistingIds'; readonly existingIds: ExistingIdRule };

export function createImportState(collection: string | undefined): ImportState {
  return {
    isReading: false,
    columns: [],
    emptyCells: 'omit',
    isUnguarding: false,
    isNewCollection: collection === undefined,
    collection: collection ?? '',
    existingIds: 'report'
  };
}

function lookAt(state: ImportState, request: MongoImportPreviewRequest): ImportState {
  const look = { ...request, id: (state.look?.id ?? 0) + 1 };
  return { ...state, look, isReading: true, previewFailure: undefined };
}

/** Looks again at the same file, with what is known of it and one thing changed. */
function lookAgain(
  state: ImportState,
  change: Omit<MongoImportPreviewRequest, 'filePath'>
): ImportState {
  if (!state.look) return state;
  const { filePath } = state.look;
  const csv = state.preview?.csv;
  return lookAt(state, {
    filePath,
    format: state.preview?.format,
    delimiter: csv?.delimiter,
    hasHeader: csv?.hasHeader,
    ...change
  });
}

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  switch (action.type) {
    case 'chooseFile':
      return lookAt({ ...state, preview: undefined, columns: [] }, { filePath: action.filePath });
    case 'setFormat':
      return lookAgain(state, { format: action.format });
    case 'setDelimiter':
      return lookAgain(state, { delimiter: action.delimiter });
    case 'setHeader':
      return lookAgain(state, { hasHeader: action.hasHeader });
    case 'previewRead': {
      if (action.id !== state.look?.id) return state;
      const { preview } = action;
      return {
        ...state,
        isReading: false,
        preview,
        columns: preview.csv?.columns ?? [],
        isUnguarding: preview.csv?.hasGuards ?? false
      };
    }
    case 'previewFailed':
      if (action.id !== state.look?.id) return state;
      return { ...state, isReading: false, preview: undefined, previewFailure: action.message };
    case 'setColumn': {
      const { at, column } = action;
      return { ...state, columns: state.columns.map((old, i) => (i === at ? column : old)) };
    }
    case 'setEmptyCells':
      return { ...state, emptyCells: action.emptyCells };
    case 'setUnguarding':
      return { ...state, isUnguarding: action.isUnguarding };
    case 'setIsNew':
      return { ...state, isNewCollection: action.isNewCollection };
    case 'setCollection':
      return { ...state, collection: action.collection };
    case 'setExistingIds':
      return { ...state, existingIds: action.existingIds };
    default:
      return action satisfies never;
  }
}

function layoutOf({
  preview,
  columns,
  emptyCells,
  isUnguarding
}: ImportState): MongoFileLayout | undefined {
  if (!preview) return undefined;
  if (preview.format !== 'csv') return { kind: preview.format };
  if (!preview.csv) return undefined;
  const { delimiter, hasHeader } = preview.csv;
  return { kind: 'csv', delimiter, hasHeader, columns, emptyCells, isUnguarding };
}

/** Why documents cannot be made of the CSV columns as they are. */
export function columnsProblem({ preview, columns }: ImportState): string | undefined {
  return preview?.format === 'csv' && columns.length > 0 ? csvColumnsProblem(columns) : undefined;
}

export function collectionProblem(
  { collection, isNewCollection }: ImportState,
  database: string
): string | undefined {
  if (collection.includes('$')) return 'The name of a collection cannot have a $.';
  if (isNewCollection && collection !== collection.trim()) {
    return 'The name of a new collection cannot start or end with a space.';
  }
  return serverPlaceRefusal(database, collection);
}

/** Undefined while something is missing or wrong. */
export function importRequest(
  state: ImportState,
  database: string
): MongoImportRequest | undefined {
  const { look, isReading, preview, isNewCollection, collection, existingIds } = state;
  const layout = layoutOf(state);
  if (!look || isReading || !layout || collection === '') return undefined;
  // A file that breaks off later can still give the documents before that.
  const hasNothing = preview?.records.length === 0 && (preview.csv?.columns.length ?? 0) === 0;
  if (hasNothing && preview.problem !== undefined) return undefined;
  if (columnsProblem(state) || collectionProblem(state, database)) return undefined;
  const { filePath } = look;
  return { database, collection, filePath, layout, existingIds, isNewCollection };
}
