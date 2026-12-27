// ──────────────────────────────────────────────
// documentsState.ts: the state of one Documents tab, as a pure reducer. A request is part of the state and has an id: a
// new one takes the place of the last, and an answer whose id is no longer the current one changes nothing.
// `useMongoDocuments` runs whatever request the state holds.
// ──────────────────────────────────────────────

import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import type { DocumentTextFormat } from '@ext/dialect-mongodb/shared/documentRows';
import type { MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import { findQuery, type MongoExplainedQuery } from '@ext/dialect-mongodb/shared/explainOps';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type {
  MongoMissingCollection,
  MongoCollectionInfo,
  MongoCountResult,
  MongoFindPageRequest,
  MongoPageStart
} from '@ext/dialect-mongodb/shared/ops';
import { documentId } from '@ext/dialect-mongodb/shared/stagedEdits';

export const QUERY_FIELDS = ['filter', 'projection', 'sort', 'collation'] as const;
export type QueryField = (typeof QUERY_FIELDS)[number];
export type QueryDraft = Readonly<Record<QueryField, string>>;

/** The query as it runs: canonical EJSON of each part that is not blank. */
export type DocumentsQuery = Pick<
  MongoFindPageRequest,
  'filterEjson' | 'projectionEjson' | 'sortEjson' | 'collationEjson'
>;

export type DocumentsView = 'table' | 'json' | 'tree';

/** How many documents are read at once: the server sends at most this many with an answer. */
const BATCH_SIZE = 50;
/** How many more each "load more" brings, in several answers. */
const ROWS_AT_A_TIME = 200;

/** A column by its path, so that it is still the same one when others come and go. */
export interface LocalSort {
  readonly path: readonly string[];
  readonly direction: 'ASC' | 'DESC';
}

export interface DocumentsPage {
  /** Of the request that began it: what more is loaded belongs to the same list. */
  readonly id: number;
  /** What it was loaded with: `state.query` itself while that is still the one in force. */
  readonly query: DocumentsQuery;
  readonly documents: readonly ShownDocument[];
  readonly next?: MongoPageStart;
  readonly sortsInMemory: boolean;
  readonly elapsedMs: number;
  /** More was asked for, but the order had changed. */
  readonly isFirstPageAgain?: boolean;
  readonly missing?: MongoMissingCollection;
  /** Reading ended before the number asked for, because the documents are large. */
  readonly isCut: boolean;
}

/** What is being read: all of it again, or what comes after the documents that are there. */
interface LoadGoal {
  /** How many documents there are to be in the end. */
  readonly wanted: number;
  readonly isMore: boolean;
}

export type PageLoad =
  | { readonly kind: 'idle' }
  | (LoadGoal & {
      readonly kind: 'loading';
      readonly id: number;
      readonly limit: number;
      readonly start?: MongoPageStart;
      /** What came of a refresh so far: the old documents stay until it is over. */
      readonly soFar?: DocumentsPage;
    })
  | (LoadGoal & { readonly kind: 'stopped' })
  | (LoadGoal & { readonly kind: 'failed'; readonly message: string });

export type DocumentCount =
  | { readonly kind: 'none' }
  | { readonly kind: 'counting'; readonly id: number; readonly isExact: boolean }
  | { readonly kind: 'known'; readonly count: number; readonly isEstimate: boolean }
  | { readonly kind: 'failed'; readonly message: string };

export type CollectionInfoLoad =
  | { readonly kind: 'loading'; readonly id: number }
  | { readonly kind: 'known'; readonly info: MongoCollectionInfo }
  | { readonly kind: 'failed'; readonly message: string };

/** One stub being loaded whole; `at` is its place on the page. */
export interface StubRead {
  readonly id: number;
  readonly at: number;
  readonly keyEjson: string;
}

export interface DocumentsState {
  readonly draft: QueryDraft;
  readonly problems: Readonly<Partial<Record<QueryField, MongoScriptProblem>>>;
  readonly showsOptions: boolean;
  readonly query: DocumentsQuery;
  readonly localSort?: LocalSort;
  /** Columns shown by the fields in them, by `columnKey`. */
  readonly expanded: readonly string[];
  /** The last column that stays in place while the others scroll, by name. */
  readonly frozenColumn?: string;
  readonly view: DocumentsView;
  readonly format: DocumentTextFormat;
  readonly load: PageLoad;
  /** Stays on screen while another page loads or fails to. */
  readonly page?: DocumentsPage;
  readonly count: DocumentCount;
  readonly info: CollectionInfoLoad;
  readonly stubRead?: StubRead;
  readonly lastId: number;
}

/** What a tab gets back when it is mounted again. */
export type DocumentsSettings = Pick<
  DocumentsState,
  'draft' | 'query' | 'localSort' | 'expanded' | 'frozenColumn' | 'showsOptions' | 'view' | 'format'
>;

export type DocumentsAction =
  | { readonly type: 'edit'; readonly field: QueryField; readonly text: string }
  | { readonly type: 'toggleOptions' }
  | { readonly type: 'showProblems' }
  | { readonly type: 'run' | 'reset' | 'stop' | 'refresh' | 'retry' | 'loadMore' }
  | { readonly type: 'sortLocally'; readonly sort?: LocalSort }
  | { readonly type: 'toggleExpanded'; readonly column: string }
  /** Absent for no column. */
  | { readonly type: 'freeze'; readonly column?: string }
  | { readonly type: 'setView'; readonly view: DocumentsView }
  | { readonly type: 'setFormat'; readonly format: DocumentTextFormat }
  | {
      readonly type: 'pageLoaded';
      readonly id: number;
      readonly documents: readonly ShownDocument[];
      readonly next?: MongoPageStart;
      readonly sortsInMemory: boolean;
      readonly elapsedMs: number;
      readonly isFirstPageAgain?: boolean;
      readonly missing?: MongoMissingCollection;
    }
  | { readonly type: 'pageFailed'; readonly id: number; readonly message: string }
  | { readonly type: 'countExactly' }
  | { readonly type: 'stopCount' }
  | { readonly type: 'counted'; readonly id: number; readonly result: MongoCountResult }
  | { readonly type: 'countFailed'; readonly id: number; readonly message: string }
  | { readonly type: 'infoLoaded'; readonly id: number; readonly info: MongoCollectionInfo }
  | { readonly type: 'infoFailed'; readonly id: number; readonly message: string }
  | { readonly type: 'readStub'; readonly at: number }
  /** `value` is absent when the document is gone. */
  | { readonly type: 'stubLoaded'; readonly id: number; readonly value?: MongoObject }
  | { readonly type: 'stubFailed'; readonly id: number; readonly message: string }
  /** Newer versions of documents, by `documentId`: those that are on the page take their place. */
  | {
      readonly type: 'documentsWritten';
      readonly target: MongoEditTarget;
      readonly written: ReadonlyMap<string, MongoObject>;
    };

const EMPTY_DRAFT: QueryDraft = { filter: '', projection: '', sort: '', collation: '' };

const DEFAULT_SETTINGS: DocumentsSettings = {
  draft: EMPTY_DRAFT,
  query: {},
  expanded: [],
  frozenColumn: '_id',
  showsOptions: false,
  view: 'table',
  format: 'shell'
};

export function createDocumentsState(settings = DEFAULT_SETTINGS): DocumentsState {
  return {
    ...settings,
    problems: {},
    load: { kind: 'loading', id: 1, limit: BATCH_SIZE, wanted: ROWS_AT_A_TIME, isMore: false },
    count: { kind: 'none' },
    info: { kind: 'loading', id: 2 },
    lastId: 2
  };
}

export function documentsReducer(state: DocumentsState, action: DocumentsAction): DocumentsState {
  switch (action.type) {
    case 'edit':
      return {
        ...state,
        draft: { ...state.draft, [action.field]: action.text },
        problems: { ...state.problems, [action.field]: undefined }
      };
    case 'toggleOptions':
      return { ...state, showsOptions: !state.showsOptions };
    case 'run':
      return run(state);
    case 'showProblems':
      return withProblems(state, readDraft(state.draft).problems);
    case 'reset':
      return run({ ...state, draft: EMPTY_DRAFT });
    case 'stop': {
      const { load } = state;
      if (load.kind !== 'loading') return state;
      const { wanted, isMore } = load;
      return withoutStalePage({ ...state, load: { kind: 'stopped', wanted, isMore } });
    }
    case 'refresh':
      return refresh(state, state.page?.documents.length);
    case 'retry': {
      const { load } = state;
      if (load.kind !== 'failed' && load.kind !== 'stopped') return state;
      return load.isMore ? loadMore(state) : refresh(state, load.wanted);
    }
    case 'loadMore':
      return state.load.kind === 'loading' ? state : loadMore(state);
    case 'sortLocally':
      return { ...state, localSort: action.sort };
    case 'toggleExpanded': {
      const { column } = action;
      const { expanded } = state;
      return {
        ...state,
        expanded: expanded.includes(column)
          ? expanded.filter(other => other !== column)
          : [...expanded, column]
      };
    }
    case 'freeze':
      return { ...state, frozenColumn: action.column };
    case 'setView':
      return { ...state, view: action.view };
    case 'setFormat':
      return { ...state, format: action.format };
    case 'pageLoaded':
    case 'pageFailed':
      return pageAnswered(state, action);
    case 'countExactly':
    case 'stopCount':
    case 'counted':
    case 'countFailed':
      return countReducer(state, action);
    case 'infoLoaded':
      if (state.info.kind !== 'loading' || state.info.id !== action.id) return state;
      return withEstimate({ ...state, info: { kind: 'known', info: action.info } });
    case 'infoFailed':
      if (state.info.kind !== 'loading' || state.info.id !== action.id) return state;
      return { ...state, info: { kind: 'failed', message: action.message } };
    case 'readStub':
    case 'stubLoaded':
    case 'stubFailed':
      return stubReducer(state, action);
    case 'documentsWritten':
      return withWritten(state, action);
    default:
      return action satisfies never;
  }
}

// ── Pages ──

function startLoad(
  state: DocumentsState,
  goal: LoadGoal,
  loaded: number,
  from: { readonly start?: MongoPageStart; readonly soFar?: DocumentsPage } = {}
): DocumentsState {
  const id = state.lastId + 1;
  const limit = Math.min(BATCH_SIZE, goal.wanted - loaded);
  return { ...state, load: { kind: 'loading', id, limit, ...goal, ...from }, lastId: id };
}

interface DraftParts {
  readonly problems: DocumentsState['problems'];
  /** The parts that ask for something: `{}` asks for nothing, as blank text does. */
  readonly objects: Readonly<Partial<Record<QueryField, MongoObject>>>;
}

function readDraft(draft: QueryDraft): DraftParts {
  const problems: Partial<Record<QueryField, MongoScriptProblem>> = {};
  const objects: Partial<Record<QueryField, MongoObject>> = {};
  for (const field of QUERY_FIELDS) {
    const result = readObjectText(draft[field]);
    if (!result.ok) problems[field] = result.problem;
    else if (result.object?.entries.length) objects[field] = result.object;
  }
  return { problems, objects };
}

/** Why the user must agree before this query runs, such as JavaScript in it that the server would run. */
export function confirmationsOf(draft: QueryDraft): readonly string[] {
  const { problems, objects } = readDraft(draft);
  if (Object.keys(problems).length > 0) return [];
  const { filter = mongoObject() } = objects;
  const options = optionsOf(objects);
  const verdict = guardMongoCommand({ kind: 'find', collection: '', filter, options });
  // Refused on every connection: the worker says why.
  return verdict.refusal ? [] : verdict.confirm;
}

function optionsOf(objects: DraftParts['objects']): MongoObject {
  const names = ['projection', 'sort', 'collation'] as const;
  return mongoObject(
    names.flatMap(name => (objects[name] ? [[name, objects[name]] as const] : []))
  );
}

/** What the draft asks for, to explain it. Without the limit of a page. Absent when a part of it is wrong. */
export function draftQuery(collection: string, draft: QueryDraft): MongoExplainedQuery | undefined {
  const { problems, objects } = readDraft(draft);
  if (Object.keys(problems).length > 0) return undefined;
  return findQuery(collection, objects.filter ?? mongoObject(), optionsOf(objects));
}

function withProblems(state: DocumentsState, problems: DraftParts['problems']): DocumentsState {
  const inOptions = QUERY_FIELDS.some(field => field !== 'filter' && problems[field]);
  return { ...state, problems, showsOptions: state.showsOptions || inOptions };
}

/** A part of the draft that is wrong stops the run and keeps the page that is there. */
function run(state: DocumentsState): DocumentsState {
  const { problems, objects } = readDraft(state.draft);
  if (Object.keys(problems).length > 0) return withProblems(state, problems);
  const textOf = (field: QueryField) => objects[field] && writeEjson(objects[field]);
  const query: DocumentsQuery = {
    filterEjson: textOf('filter'),
    projectionEjson: textOf('projection'),
    sortEjson: textOf('sort'),
    collationEjson: textOf('collation')
  };
  // Another order from the server is what the user asked for last.
  return refresh({ ...state, problems, query, localSort: undefined });
}

/** Reads from the start, and as many as there were: the collection may have changed, so what was counted no longer holds. */
function refresh(state: DocumentsState, shown = 0): DocumentsState {
  const goal = { wanted: Math.max(ROWS_AT_A_TIME, shown), isMore: false };
  const loading = startLoad({ ...state, count: { kind: 'none' }, stubRead: undefined }, goal, 0);
  if (loading.info.kind !== 'failed') return withEstimate(loading);
  const id = loading.lastId + 1;
  return { ...loading, info: { kind: 'loading', id }, lastId: id };
}

function loadMore(state: DocumentsState): DocumentsState {
  const { page } = state;
  if (!page?.next || page.query !== state.query) return state;
  const loaded = page.documents.length;
  const goal = { wanted: loaded + ROWS_AT_A_TIME, isMore: true };
  return startLoad(state, goal, loaded, { start: page.next });
}

function pageAnswered(
  state: DocumentsState,
  action: Extract<DocumentsAction, { type: 'pageLoaded' | 'pageFailed' }>
): DocumentsState {
  const { load } = state;
  if (load.kind !== 'loading' || load.id !== action.id) return state;
  const { isMore, wanted, limit, soFar } = load;
  if (action.type === 'pageFailed') {
    const { message } = action;
    return withoutStalePage({ ...state, load: { kind: 'failed', isMore, wanted, message } });
  }
  const { id, documents, next, sortsInMemory, isFirstPageAgain, missing, elapsedMs } = action;
  // What came before: nothing where the answer starts from the first document again.
  const before = isFirstPageAgain ? undefined : isMore ? state.page : soFar;
  const isCut = next !== undefined && documents.length < limit;
  const page: DocumentsPage = {
    id: before?.id ?? id,
    query: state.query,
    documents: before ? [...before.documents, ...documents] : documents,
    next,
    sortsInMemory,
    elapsedMs: (before?.elapsedMs ?? 0) + elapsedMs,
    isFirstPageAgain,
    missing,
    isCut
  };
  const loaded = page.documents.length;
  const goesOn = next !== undefined && !isCut && loaded < wanted;
  // The documents of another query give way to the first that come; those of the same one stay until the rest is here.
  const isShown = !goesOn || isMore || state.page?.query !== state.query;
  const stubRead = isMore ? state.stubRead : undefined;
  const shown = { ...state, page: isShown ? page : state.page, stubRead };
  if (!goesOn) return { ...shown, load: { kind: 'idle' } };
  // Once the first of a new query are shown, the rest is more of the same.
  return startLoad(shown, { wanted, isMore: isShown }, loaded, {
    start: next,
    soFar: isShown ? undefined : page
  });
}

/** The documents of an earlier query must not stay on screen as if they matched the new one. */
function withoutStalePage(state: DocumentsState): DocumentsState {
  return state.page?.query === state.query ? state : { ...state, page: undefined };
}

// ── Count ──

/** The collection's own estimate is instant. A view has none, and a filter needs a real count, which the user asks for. */
function withEstimate(state: DocumentsState): DocumentsState {
  const { info, query, count } = state;
  const hasEstimate = info.kind === 'known' && info.info.kind === 'collection';
  if (!hasEstimate || query.filterEjson !== undefined || count.kind !== 'none') return state;
  return startCount(state, false);
}

function startCount(state: DocumentsState, isExact: boolean): DocumentsState {
  const id = state.lastId + 1;
  return { ...state, count: { kind: 'counting', id, isExact }, lastId: id };
}

function countReducer(
  state: DocumentsState,
  action: Extract<
    DocumentsAction,
    { type: 'countExactly' | 'stopCount' | 'counted' | 'countFailed' }
  >
): DocumentsState {
  const { count } = state;
  if (action.type === 'countExactly') return startCount(state, true);
  if (action.type === 'stopCount') return withEstimate({ ...state, count: { kind: 'none' } });
  if (count.kind !== 'counting' || action.id !== count.id) return state;
  if (action.type === 'counted') return { ...state, count: { kind: 'known', ...action.result } };
  // Nobody asked for the estimate, so its failure is only logged.
  return {
    ...state,
    count: count.isExact ? { kind: 'failed', message: action.message } : { kind: 'none' }
  };
}

// ── Stubs ──

function stubReducer(
  state: DocumentsState,
  action: Extract<DocumentsAction, { type: 'readStub' | 'stubLoaded' | 'stubFailed' }>
): DocumentsState {
  const { page, stubRead } = state;
  if (!page) return state;
  if (action.type === 'readStub') {
    const stub = page.documents[action.at];
    if (stub?.kind !== 'stub') return state;
    const id = state.lastId + 1;
    return {
      ...state,
      page: withDocument(page, action.at, { ...stub, error: undefined }),
      stubRead: { id, at: action.at, keyEjson: stub.keyEjson },
      lastId: id
    };
  }
  if (!stubRead || stubRead.id !== action.id) return state;
  const stub = page.documents[stubRead.at];
  if (stub?.kind !== 'stub') return state;
  return {
    ...state,
    page: withDocument(page, stubRead.at, answeredStub(stub, action)),
    stubRead: undefined
  };
}

function answeredStub(
  stub: Extract<ShownDocument, { kind: 'stub' }>,
  action: Extract<DocumentsAction, { type: 'stubLoaded' | 'stubFailed' }>
): ShownDocument {
  if (action.type === 'stubFailed') return { ...stub, error: action.message };
  const { value } = action;
  return value
    ? { kind: 'document', value, byteLength: stub.byteLength }
    : { kind: 'gone', key: stub.key };
}

function withDocument(page: DocumentsPage, at: number, document: ShownDocument): DocumentsPage {
  return { ...page, documents: page.documents.map((old, i) => (i === at ? document : old)) };
}

function withWritten(
  state: DocumentsState,
  { target, written }: Extract<DocumentsAction, { type: 'documentsWritten' }>
): DocumentsState {
  const { page } = state;
  if (!page || written.size === 0) return state;
  const documents = page.documents.map((shown): ShownDocument => {
    const id = shown.kind === 'document' ? documentId(target, shown.value) : undefined;
    const value = id === undefined ? undefined : written.get(id);
    return value ? { kind: 'document', value, byteLength: bsonByteLength(value) } : shown;
  });
  return { ...state, page: { ...page, documents } };
}

// ── What the footer says ──

/** "200 of about 2,400,000 documents"; once all are loaded, the total is known without a count. */
export function rangeText(page: DocumentsPage, count: DocumentCount): string {
  const loaded = page.documents.length;
  const text = number(loaded);
  if (!page.next)
    return loaded === 0 ? 'No documents' : `${text} document${loaded === 1 ? '' : 's'}`;
  if (count.kind !== 'known') return `${text} documents loaded`;
  return `${text} of ${count.isEstimate ? 'about ' : ''}${number(count.count)} documents`;
}

function number(value: number): string {
  return value.toLocaleString('en-US');
}

/** The one field the query sorts by, as a header shows it. */
export function databaseSort({ sortEjson }: DocumentsQuery): LocalSort | undefined {
  if (sortEjson === undefined) return undefined;
  const { entries } = readEjsonObject(sortEjson);
  const [first] = entries;
  if (entries.length !== 1 || !first || !('text' in first[1])) return undefined;
  const direction = Number(first[1].text);
  if (direction !== 1 && direction !== -1) return undefined;
  return { path: first[0].split('.'), direction: direction === 1 ? 'ASC' : 'DESC' };
}
