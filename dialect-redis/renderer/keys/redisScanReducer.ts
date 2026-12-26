// ──────────────────────────────────────────────
// Pure reducer for the Redis key browser's SCAN state.
//
// Keeps loaded keys in immutable page batches so React StrictMode double-invocations stay pure,
// while consumers feed newly appended batches into `KeyTreeState` in O(n).
// ──────────────────────────────────────────────

import {
  REDIS_KEY_LOAD_LIMIT,
  type RedisBytes,
  type RedisScanCursor
} from '@ext/dialect-redis/shared/redisKeys';

export type RedisScanStatus = 'idle' | 'scanning' | 'capped' | 'done' | 'error';

export interface RedisScanState {
  /** Monotonically incremented whenever filters change or a refresh starts; stale pages are ignored. */
  readonly generation: number;
  readonly matchInput: string;
  readonly typeFilter: string;
  /** Immutable batches of distinct keys arrived in this generation. */
  readonly batches: readonly (readonly RedisBytes[])[];
  readonly keyCount: number;
  readonly cursor: RedisScanCursor | undefined;
  readonly done: boolean;
  readonly target: number;
  readonly status: RedisScanStatus;
  readonly error: string | null;
  /** Cluster mode: shards scanned again from the start this scan because their master changed (a failover). */
  readonly restartedNodes?: number;
}

export type RedisScanAction =
  | { type: 'start'; matchInput?: string; typeFilter?: string }
  | {
      type: 'page';
      generation: number;
      keys: readonly RedisBytes[];
      cursor: RedisScanCursor;
      done: boolean;
      restartedNodes?: number;
    }
  | { type: 'loadMore' }
  | { type: 'retry' }
  | { type: 'error'; generation: number; message: string };

/** What a scan looks for. */
export interface RedisScanFilter {
  readonly matchInput: string;
  readonly typeFilter: string;
}

export function createInitialScanState(filter?: RedisScanFilter): RedisScanState {
  return {
    generation: 1,
    matchInput: filter?.matchInput ?? '',
    typeFilter: filter?.typeFilter ?? '',
    batches: [],
    keyCount: 0,
    cursor: undefined,
    done: false,
    target: REDIS_KEY_LOAD_LIMIT,
    status: 'scanning',
    error: null
  };
}

export function redisScanReducer(state: RedisScanState, action: RedisScanAction): RedisScanState {
  switch (action.type) {
    case 'start':
      return {
        generation: state.generation + 1,
        matchInput: action.matchInput ?? state.matchInput,
        typeFilter: action.typeFilter ?? state.typeFilter,
        batches: [],
        keyCount: 0,
        cursor: undefined,
        done: false,
        target: REDIS_KEY_LOAD_LIMIT,
        status: 'scanning',
        error: null
      };

    case 'page': {
      if (action.generation !== state.generation) return state;
      const batches = action.keys.length > 0 ? [...state.batches, action.keys] : state.batches;
      const keyCount = state.keyCount + action.keys.length;
      const cursor = action.done ? undefined : action.cursor;
      const status: RedisScanStatus = action.done
        ? 'done'
        : keyCount >= state.target
          ? 'capped'
          : 'scanning';
      return {
        ...state,
        batches,
        keyCount,
        cursor,
        done: action.done,
        status,
        error: null,
        ...(action.restartedNodes
          ? { restartedNodes: (state.restartedNodes ?? 0) + action.restartedNodes }
          : {})
      };
    }

    case 'loadMore':
      if (state.done || state.status === 'scanning') return state;
      return {
        ...state,
        target: state.target + REDIS_KEY_LOAD_LIMIT,
        status: 'scanning',
        error: null
      };

    case 'retry':
      if (state.status !== 'error') return state;
      return {
        ...state,
        status: 'scanning',
        error: null
      };

    case 'error':
      if (action.generation !== state.generation) return state;
      return {
        ...state,
        status: 'error',
        error: action.message
      };

    default:
      return action satisfies never;
  }
}
