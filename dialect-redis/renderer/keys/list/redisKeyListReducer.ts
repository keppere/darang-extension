// ──────────────────────────────────────────────
// What the key table holds: the search and sort, the rows read so far, and where the next page starts.
// ──────────────────────────────────────────────

import type { RedisBytes, RedisScanCursor } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisKeyRow } from './keyColumns';

/** Rows a page adds, as in the tables of the other dialects. */
export const KEY_PAGE = 200;
/** Refresh reads as many rows as are shown, up to this many. */
const MAX_REFRESH = 1000;

export type RedisKeySearch =
  | {
      readonly mode: 'name';
      /** What was typed: a word, or a pattern. */
      readonly text: string;
      /** A `TYPE` name, or empty for all. */
      readonly type: string;
    }
  | {
      readonly mode: 'content';
      readonly index: string;
      readonly query: string;
      /** The index's fields: the columns. */
      readonly fields: readonly string[];
    };

export interface RedisKeySort {
  readonly column: string;
  readonly direction: 'ASC' | 'DESC';
  /** `local` orders the rows that are shown; `database` every key of the search. */
  readonly type: 'local' | 'database';
}

export interface RedisKeyQuery {
  readonly search: RedisKeySearch;
  readonly sort: RedisKeySort | null;
}

/** Where the next page starts. */
export interface RedisKeyPosition {
  readonly cursor?: RedisScanCursor;
  /** Keys that are found and not shown yet: SCAN gives more than were asked for, and a sort gives all of them. */
  readonly waiting: readonly RedisBytes[];
  /** Documents of a search by content that were read. */
  readonly offset: number;
  /** Nothing is left to find on the server. */
  readonly isComplete: boolean;
}

export const LIST_START: RedisKeyPosition = { waiting: [], offset: 0, isComplete: false };

export interface RedisKeyListRequest {
  readonly id: number;
  /** `first` reads from the start and replaces the rows; `more` adds a page. */
  readonly kind: 'first' | 'more';
  readonly count: number;
}

export interface RedisKeyListState {
  readonly query: RedisKeyQuery;
  /** The query the rows are from: the old rows stay until the first new ones arrive. */
  readonly shown: RedisKeyQuery;
  readonly rows: readonly RedisKeyRow[];
  readonly position: RedisKeyPosition;
  /** Every match, where the server or a finished sort tells it. */
  readonly total?: number;
  /** Every key of the database, whatever the search. */
  readonly databaseSize?: number;
  /** What is being read now. */
  readonly request: RedisKeyListRequest | null;
  readonly lastRequestId: number;
  /** Keys read so far for a database sort. */
  readonly sortProgress?: number;
  readonly error?: string;
  readonly elapsedMs?: number;
  /** Cluster mode: shards read again from the start because their master changed. */
  readonly restartedNodes: number;
}

export interface RedisKeyRowsLoaded {
  readonly rows: readonly RedisKeyRow[];
  readonly position: RedisKeyPosition;
  readonly total?: number;
  readonly databaseSize?: number;
  readonly restartedNodes?: number;
}

export type RedisKeyListAction =
  | { type: 'search'; search: RedisKeySearch }
  | { type: 'sort'; sort: RedisKeySort | null }
  | { type: 'refresh' }
  | { type: 'loadMore' }
  | { type: 'stop' }
  /** Part of what `request` asked for. */
  | ({ type: 'loaded'; requestId: number } & RedisKeyRowsLoaded)
  | { type: 'sortProgress'; requestId: number; read: number }
  | { type: 'finished'; requestId: number; elapsedMs: number }
  | { type: 'failed'; requestId: number; message: string }
  /** One key was read again after a change; `previousKey` is its bytes before a rename. */
  | { type: 'rowRead'; row: RedisKeyRow; previousKey: string }
  | { type: 'rowsRemoved'; keys: readonly string[] }
  /** A read or delete beside the list's own requests failed. */
  | { type: 'rowsFailed'; message: string };

export function initialKeyList(query: RedisKeyQuery): RedisKeyListState {
  return {
    query,
    shown: query,
    rows: [],
    position: LIST_START,
    request: { id: 1, kind: 'first', count: KEY_PAGE },
    lastRequestId: 1,
    restartedNodes: 0
  };
}

function withRequest(
  state: RedisKeyListState,
  kind: RedisKeyListRequest['kind'],
  count: number
): RedisKeyListState {
  const id = state.lastRequestId + 1;
  return {
    ...state,
    request: { id, kind, count },
    lastRequestId: id,
    sortProgress: undefined,
    error: undefined
  };
}

/** The state when a request ends without all it asked for: query and rows have to belong together again. */
function settled(state: RedisKeyListState): RedisKeyListState {
  const ended = { ...state, request: null, sortProgress: undefined };
  if (state.query === state.shown) return ended;
  // Only the sort differs: the rows are still those of the search, in the order they had.
  if (state.query.search === state.shown.search) return { ...ended, query: state.shown };
  return { ...ended, shown: state.query, rows: [], position: LIST_START, total: undefined };
}

export function hasMoreKeys({ position, rows, error }: RedisKeyListState): boolean {
  // A search that failed at once has nothing to go on from; it can only be tried again.
  if (error && rows.length === 0) return false;
  return position.waiting.length > 0 || !position.isComplete;
}

function haveSameColumns(a: RedisKeySearch, b: RedisKeySearch): boolean {
  if (a.mode === 'content' && b.mode === 'content') return a.index === b.index;
  return a.mode === b.mode;
}

export function redisKeyListReducer(
  state: RedisKeyListState,
  action: RedisKeyListAction
): RedisKeyListState {
  switch (action.type) {
    case 'search': {
      // A sort by a column that the other search or index has means nothing here.
      const sort = haveSameColumns(action.search, state.query.search) ? state.query.sort : null;
      return withRequest({ ...state, query: { search: action.search, sort } }, 'first', KEY_PAGE);
    }

    case 'sort': {
      const query = { ...state.query, sort: action.sort };
      const isReadAgain = action.sort?.type === 'database' || state.query.sort?.type === 'database';
      if (isReadAgain) return withRequest({ ...state, query }, 'first', KEY_PAGE);
      return { ...state, query, shown: { ...state.shown, sort: action.sort } };
    }

    case 'refresh':
      return withRequest(
        state,
        'first',
        Math.min(MAX_REFRESH, Math.max(KEY_PAGE, state.rows.length))
      );

    case 'loadMore':
      if (state.request || !hasMoreKeys(state)) return state;
      return withRequest(state, 'more', KEY_PAGE);

    case 'stop':
      return state.request ? settled(state) : state;

    case 'loaded': {
      const { request } = state;
      if (request?.id !== action.requestId) return state;
      const isReplacing = request.kind === 'first';
      return {
        ...state,
        shown: state.query,
        // The parts after the first one add to it.
        request: { ...request, kind: 'more' },
        rows: isReplacing ? action.rows : [...state.rows, ...action.rows],
        position: action.position,
        total: action.total,
        databaseSize: action.databaseSize ?? state.databaseSize,
        sortProgress: undefined,
        restartedNodes: (isReplacing ? 0 : state.restartedNodes) + (action.restartedNodes ?? 0)
      };
    }

    case 'sortProgress':
      return state.request?.id === action.requestId
        ? { ...state, sortProgress: action.read }
        : state;

    case 'finished':
      return state.request?.id === action.requestId
        ? { ...state, request: null, sortProgress: undefined, elapsedMs: action.elapsedMs }
        : state;

    case 'failed':
      return state.request?.id === action.requestId
        ? { ...settled(state), error: action.message }
        : state;

    case 'rowRead': {
      const { row, previousKey } = action;
      const isShown = state.rows.some(({ key }) => key.bytes === previousKey);
      return {
        ...state,
        // A new key goes on top: no place in the server's order can be told for it.
        rows: isShown
          ? state.rows.map(old => (old.key.bytes === previousKey ? row : old))
          : [row, ...state.rows]
      };
    }

    case 'rowsFailed':
      return { ...state, error: action.message };

    case 'rowsRemoved': {
      const gone = new Set(action.keys);
      const rows = state.rows.filter(({ key }) => !gone.has(key.bytes));
      const removed = state.rows.length - rows.length;
      const less = (count: number | undefined) =>
        count === undefined ? undefined : Math.max(0, count - removed);
      return {
        ...state,
        rows,
        total: less(state.total),
        databaseSize: less(state.databaseSize),
        position: {
          ...state.position,
          offset: Math.max(0, state.position.offset - removed),
          waiting: state.position.waiting.filter(key => !gone.has(key.bytes))
        }
      };
    }
  }
}
