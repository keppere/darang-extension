// ──────────────────────────────────────────────
// changesState.ts: the state of a Changes tab, as a pure reducer. A pause, another filter, a lost connection and a tab
// that was put away all end the stream and later start another one from `positionEjson`, so no change is lost or shown twice.
// ──────────────────────────────────────────────

import {
  changesFilterVerdict,
  MONGO_CHANGE_KINDS,
  type MongoChange,
  type MongoChangeKind,
  type MongoChangesItem,
  type MongoChangesRequest
} from '@ext/dialect-mongodb/shared/changes';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import type { ChangesFailure } from './changes.api';

/** The oldest ones make room for new ones. */
export const MAX_CHANGES = 1_000;
const MAX_TEXT_LENGTH = 32 * 1024 * 1024;

export interface ChangeEntry {
  readonly id: number;
  readonly change: MongoChange;
  readonly textLength: number;
}

export type ChangesStatus =
  | { readonly kind: 'starting' }
  | { readonly kind: 'watching' }
  | { readonly kind: 'reconnecting'; readonly message: string }
  | { readonly kind: 'paused' }
  /** The collection or database is gone or renamed. */
  | { readonly kind: 'over' }
  | ({ readonly kind: 'failed' } & ChangesFailure);

export type ChangesQuery = Pick<MongoChangesRequest, 'kinds' | 'filterEjson' | 'withDocuments'>;

export interface ChangesState {
  /** What `positionEjson` is a position in. Absent for a whole database. */
  readonly collection?: string;
  readonly filterText: string;
  readonly problem?: MongoScriptProblem;
  readonly query: ChangesQuery;
  readonly status: ChangesStatus;
  /** Goes up when another stream has to take over from the one that runs. */
  readonly runId: number;
  /** Absent before the first answer, and when the next stream is to start from now. */
  readonly positionEjson?: string;
  readonly isSharded: boolean;
  /** The newest first. */
  readonly entries: readonly ChangeEntry[];
  readonly nextId: number;
  /** Changes that are not in the list any more, or never were. */
  readonly missing: number;
}

export type ChangesAction =
  | { readonly type: 'editFilter'; readonly text: string }
  | { readonly type: 'applyFilter' }
  | { readonly type: 'toggleKind'; readonly kind: MongoChangeKind }
  | { readonly type: 'toggleDocuments' }
  | { readonly type: 'pause' }
  /** After a pause or a failure, from where the last stream ended. */
  | { readonly type: 'resume' }
  | { readonly type: 'watchFromNow' }
  /** The collection has another name now. */
  | { readonly type: 'renamed'; readonly collection?: string }
  | { readonly type: 'clear' }
  | {
      readonly type: 'received';
      readonly items: readonly MongoChangesItem[];
      readonly dropped: number;
    }
  | { readonly type: 'failed'; readonly failure: ChangesFailure };

export function createChangesState(collection?: string): ChangesState {
  return {
    collection,
    filterText: '',
    query: { kinds: MONGO_CHANGE_KINDS, withDocuments: true },
    status: { kind: 'starting' },
    runId: 0,
    isSharded: false,
    entries: [],
    nextId: 0,
    missing: 0
  };
}

/** Whether a stream runs, or is to run as soon as the connection is there. */
export function wantsStream({ status }: ChangesState): boolean {
  return status.kind === 'starting' || status.kind === 'watching' || status.kind === 'reconnecting';
}

/** Why the user must agree before this filter runs. */
export function filterConfirmations(filterText: string): readonly string[] {
  const result = readObjectText(filterText);
  if (!result.ok || !result.object) return [];
  const { refusal, confirm } = changesFilterVerdict(result.object);
  // Refused on every connection: the worker says why.
  return refusal ? [] : confirm;
}

export function changesReducer(state: ChangesState, action: ChangesAction): ChangesState {
  switch (action.type) {
    case 'editFilter':
      return { ...state, filterText: action.text, problem: undefined };
    case 'applyFilter':
      return applyFilter(state);
    case 'toggleKind': {
      const { kinds } = state.query;
      const isOn = kinds.includes(action.kind);
      return withQuery(state, {
        kinds: MONGO_CHANGE_KINDS.filter(kind =>
          kind === action.kind ? !isOn : kinds.includes(kind)
        )
      });
    }
    case 'toggleDocuments':
      return withQuery(state, { withDocuments: !state.query.withDocuments });
    case 'pause':
      return wantsStream(state) ? { ...state, status: { kind: 'paused' } } : state;
    case 'resume':
      return start(state);
    case 'watchFromNow':
      return start({ ...state, positionEjson: undefined });
    case 'renamed': {
      // The server refuses a position from before the rename.
      const moved = { ...state, collection: action.collection, positionEjson: undefined };
      return state.status.kind === 'paused' ? moved : start(moved);
    }
    case 'clear':
      return { ...state, entries: [], missing: 0 };
    case 'received':
      return received(state, action.items, action.dropped);
    case 'failed':
      return wantsStream(state)
        ? { ...state, status: { kind: 'failed', ...action.failure } }
        : state;
    default:
      return action satisfies never;
  }
}

function start(state: ChangesState): ChangesState {
  return { ...state, status: { kind: 'starting' }, runId: state.runId + 1 };
}

/** A paused tab takes the new query and stays paused. */
function withQuery(state: ChangesState, part: Partial<ChangesQuery>): ChangesState {
  const next = { ...state, query: { ...state.query, ...part } };
  return state.status.kind === 'paused' ? next : start(next);
}

function applyFilter(state: ChangesState): ChangesState {
  const result = readObjectText(state.filterText);
  if (!result.ok) return { ...state, problem: result.problem };
  const { object } = result;
  const filterEjson = object?.entries.length ? writeEjson(object) : undefined;
  return withQuery({ ...state, problem: undefined }, { filterEjson });
}

function received(
  state: ChangesState,
  items: readonly MongoChangesItem[],
  dropped: number
): ChangesState {
  if (!wantsStream(state)) return state;
  let { status, positionEjson, isSharded, nextId } = state;
  const added: ChangeEntry[] = [];
  for (const item of items) {
    switch (item.kind) {
      case 'change':
        added.unshift({
          id: nextId++,
          change: item.change,
          textLength: textLength(item.change)
        });
        positionEjson = item.positionEjson;
        break;
      case 'watching':
        status = { kind: 'watching' };
        positionEjson = item.positionEjson ?? positionEjson;
        isSharded = item.isSharded;
        break;
      case 'reconnecting':
        status = { kind: 'reconnecting', message: item.message };
        break;
      case 'over':
        status = { kind: 'over' };
        // The server cannot go on from the end of a collection.
        positionEjson = undefined;
        break;
      default:
        return item satisfies never;
    }
  }
  const all = [...added, ...state.entries];
  const entries = newest(all);
  const missing = state.missing + dropped + all.length - entries.length;
  return { ...state, status, positionEjson, isSharded, nextId, entries, missing };
}

function textLength({ updateEjson, documentEjson, beforeEjson, keyEjson }: MongoChange): number {
  return [updateEjson, documentEjson, beforeEjson, keyEjson].reduce(
    (sum, text) => sum + (text?.length ?? 0),
    0
  );
}

function newest(entries: readonly ChangeEntry[]): readonly ChangeEntry[] {
  let length = 0;
  const end = entries.findIndex((entry, at) => {
    length += entry.textLength;
    return at >= MAX_CHANGES || (at > 0 && length > MAX_TEXT_LENGTH);
  });
  return end === -1 ? entries : entries.slice(0, end);
}
