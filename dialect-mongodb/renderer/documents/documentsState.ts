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
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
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

/** The server sends at most 50 documents with a page. */
export const PAGE_SIZES = [10, 20, 50] as const;

/** Where a page starts, and how many documents come before it. */
interface PagePlace {
  readonly start?: MongoPageStart;
  readonly offset: number;
}

/** The pages from the first one to this one: how "previous" finds its way back. */
type PageTrail = readonly PagePlace[];

const FIRST_PAGE: PageTrail = [{ offset: 0 }];

export interface DocumentsPage {
  readonly id: number;
  /** What it was loaded with: `state.query` itself while that is still the one in force. */
  readonly query: DocumentsQuery;
  readonly documents: readonly ShownDocument[];
  readonly trail: PageTrail;
  readonly next?: MongoPageStart;
  readonly sortsInMemory: boolean;
  /** Another page was asked for, but the order had changed. */
  readonly isFirstPageAgain?: boolean;
  readonly missing?: MongoMissingCollection;
  /** It holds fewer documents than asked for, because they are large. */
  readonly isCut: boolean;
}

export type PageLoad =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly id: number; readonly trail: PageTrail }
  | { readonly kind: 'stopped'; readonly trail: PageTrail }
  | { readonly kind: 'failed'; readonly trail: PageTrail; readonly message: string };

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
  readonly pageSize: number;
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
  'draft' | 'query' | 'showsOptions' | 'pageSize' | 'view' | 'format'
>;

export type DocumentsAction =
  | { readonly type: 'edit'; readonly field: QueryField; readonly text: string }
  | { readonly type: 'toggleOptions' }
  | { readonly type: 'showProblems' }
  | { readonly type: 'run' | 'reset' | 'stop' | 'refresh' | 'retry' | 'next' | 'previous' }
  | { readonly type: 'setPageSize'; readonly pageSize: number }
  | { readonly type: 'setView'; readonly view: DocumentsView }
  | { readonly type: 'setFormat'; readonly format: DocumentTextFormat }
  | {
      readonly type: 'pageLoaded';
      readonly id: number;
      readonly documents: readonly ShownDocument[];
      readonly next?: MongoPageStart;
      readonly sortsInMemory: boolean;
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
  showsOptions: false,
  pageSize: 20,
  view: 'table',
  format: 'shell'
};

export function createDocumentsState(settings = DEFAULT_SETTINGS): DocumentsState {
  return {
    ...settings,
    problems: {},
    load: { kind: 'loading', id: 1, trail: FIRST_PAGE },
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
    case 'stop':
      if (state.load.kind !== 'loading') return state;
      return withoutStalePage({ ...state, load: { kind: 'stopped', trail: state.load.trail } });
    case 'refresh':
      return refresh(
        state,
        state.load.kind === 'idle' ? (state.page?.trail ?? FIRST_PAGE) : state.load.trail
      );
    case 'retry':
      if (state.load.kind !== 'failed' && state.load.kind !== 'stopped') return state;
      return refresh(state, state.load.trail);
    case 'next':
      return nextPage(state);
    case 'previous': {
      const { page } = state;
      if (!page || page.query !== state.query || page.trail.length === 1) return state;
      return loadPage(state, page.trail.slice(0, -1));
    }
    case 'setPageSize':
      return loadPage({ ...state, pageSize: action.pageSize }, FIRST_PAGE);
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

function loadPage(state: DocumentsState, trail: PageTrail): DocumentsState {
  const id = state.lastId + 1;
  return { ...state, load: { kind: 'loading', id, trail }, stubRead: undefined, lastId: id };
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
  return refresh({ ...state, problems, query }, FIRST_PAGE);
}

/** Loads a page whose collection may have changed: what was counted no longer holds. */
function refresh(state: DocumentsState, trail: PageTrail): DocumentsState {
  const loading = loadPage({ ...state, count: { kind: 'none' } }, trail);
  if (loading.info.kind !== 'failed') return withEstimate(loading);
  const id = loading.lastId + 1;
  return { ...loading, info: { kind: 'loading', id }, lastId: id };
}

function nextPage(state: DocumentsState): DocumentsState {
  const { page } = state;
  if (!page?.next || page.query !== state.query) return state;
  const offset = pageOffset(page) + page.documents.length;
  return loadPage(state, [...page.trail, { start: page.next, offset }]);
}

function pageAnswered(
  state: DocumentsState,
  action: Extract<DocumentsAction, { type: 'pageLoaded' | 'pageFailed' }>
): DocumentsState {
  const { load } = state;
  if (load.kind !== 'loading' || load.id !== action.id) return state;
  if (action.type === 'pageFailed') {
    const { message } = action;
    return withoutStalePage({ ...state, load: { kind: 'failed', trail: load.trail, message } });
  }
  const { id, documents, next, sortsInMemory, isFirstPageAgain, missing } = action;
  return {
    ...state,
    load: { kind: 'idle' },
    page: {
      id,
      query: state.query,
      documents,
      next,
      sortsInMemory,
      isFirstPageAgain,
      missing,
      isCut: next !== undefined && documents.length < state.pageSize,
      trail: isFirstPageAgain ? FIRST_PAGE : load.trail
    },
    stubRead: undefined
  };
}

/** The documents of an earlier query must not stay on screen as if they matched the new one. */
function withoutStalePage(state: DocumentsState): DocumentsState {
  return state.page?.query === state.query ? state : { ...state, page: undefined };
}

export function pageOffset(page: DocumentsPage): number {
  return page.trail.at(-1)?.offset ?? 0;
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

// ── What the pager says ──

/** "1 to 20 of about 2,400,000"; the last page knows the total without a count. */
export function rangeText(page: DocumentsPage, count: DocumentCount): string {
  const before = pageOffset(page);
  const last = before + page.documents.length;
  if (page.documents.length === 0) return 'No documents';
  const range = `${number(before + 1)} to ${number(last)}`;
  if (!page.next) return `${range} of ${number(last)}`;
  if (count.kind !== 'known') return range;
  return `${range} of ${count.isEstimate ? 'about ' : ''}${number(count.count)}`;
}

function number(value: number): string {
  return value.toLocaleString('en-US');
}
