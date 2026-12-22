import { describe, expect, it } from 'vitest';
import { REDIS_KEY_LOAD_LIMIT, type RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { createInitialScanState, redisScanReducer } from './redisScanReducer';

const key = (n: number): RedisBytes => ({
  bytes: Buffer.from(`k:${n}`, 'utf8').toString('base64'),
  display: `k:${n}`,
  isUtf8: true
});

describe('redisScanReducer', () => {
  it('accumulates pages until done and ignores stale generation replies', () => {
    let state = createInitialScanState();
    const g1 = state.generation;

    state = redisScanReducer(state, {
      type: 'page',
      generation: g1,
      keys: [key(1), key(2)],
      cursor: { standalone: '5' },
      done: false
    });
    expect(state.keyCount).toBe(2);
    expect(state.status).toBe('scanning');
    expect(state.cursor).toEqual({ standalone: '5' });

    state = redisScanReducer(state, { type: 'start', matchInput: 'foo' });
    expect(state.generation).toBe(g1 + 1);
    expect(state.keyCount).toBe(0);
    expect(state.cursor).toBeUndefined();
    expect(state.matchInput).toBe('foo');

    // Late page from generation 1 must be ignored.
    const unchanged = redisScanReducer(state, {
      type: 'page',
      generation: g1,
      keys: [key(3)],
      cursor: { standalone: '9' },
      done: true
    });
    expect(unchanged).toBe(state);

    state = redisScanReducer(state, {
      type: 'page',
      generation: state.generation,
      keys: [key(4)],
      cursor: {},
      done: true
    });
    expect(state.status).toBe('done');
    expect(state.done).toBe(true);
    expect(state.cursor).toBeUndefined();
  });

  it('caps at REDIS_KEY_LOAD_LIMIT and raises target on loadMore', () => {
    let state = createInitialScanState();
    const batch = Array.from({ length: REDIS_KEY_LOAD_LIMIT }, (_, i) => key(i));
    state = redisScanReducer(state, {
      type: 'page',
      generation: state.generation,
      keys: batch,
      cursor: { standalone: '42' },
      done: false
    });
    expect(state.status).toBe('capped');
    expect(state.keyCount).toBe(REDIS_KEY_LOAD_LIMIT);

    state = redisScanReducer(state, { type: 'loadMore' });
    expect(state.status).toBe('scanning');
    expect(state.target).toBe(REDIS_KEY_LOAD_LIMIT * 2);
    expect(state.cursor).toEqual({ standalone: '42' });
  });

  it('transitions to error and back to scanning on retry without losing cursor', () => {
    let state = createInitialScanState();
    state = redisScanReducer(state, {
      type: 'page',
      generation: state.generation,
      keys: [key(1)],
      cursor: { standalone: '7' },
      done: false
    });
    state = redisScanReducer(state, {
      type: 'error',
      generation: state.generation,
      message: 'boom'
    });
    expect(state.status).toBe('error');
    expect(state.error).toBe('boom');

    state = redisScanReducer(state, { type: 'retry' });
    expect(state.status).toBe('scanning');
    expect(state.error).toBeNull();
    expect(state.cursor).toEqual({ standalone: '7' });
  });
});
