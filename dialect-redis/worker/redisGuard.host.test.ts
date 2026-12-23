import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { guardRedisCommands } from './redisGuard';
import { isReadOnly } from './index';

describe('guardRedisCommands', () => {
  it('refuses write commands when readOnly is true (connection flag or request flag)', () => {
    expect(() =>
      guardRedisCommands([['SET', 'k', 'v']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).toThrowError(expect.objectContaining({ code: 'REDIS_READ_ONLY' }));

    expect(() =>
      guardRedisCommands([['DEL', 'k']], {
        readOnly: true,
        confirmDangerous: false
      })
    ).toThrowError(expect.objectContaining({ code: 'REDIS_READ_ONLY' }));
  });

  it('refuses read-only violations before ECONFIRM on a read-only connection', () => {
    expect(() =>
      guardRedisCommands([['FLUSHDB']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).toThrowError(expect.objectContaining({ code: 'REDIS_READ_ONLY' }));
  });

  it('allows read-only commands when readOnly is true and still guards confirm-list reads like KEYS', () => {
    expect(() =>
      guardRedisCommands([['GET', 'k'], ['PING']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).not.toThrow();

    expect(() =>
      guardRedisCommands([['KEYS', '*']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).toThrowError(expect.objectContaining({ code: 'ECONFIRM' }));
  });

  it('throws ECONFIRM for FLUSHDB, KEYS, and CONFIG SET when confirmDangerous is on and unconfirmed', () => {
    for (const [args, expectedPrefix] of [
      [['FLUSHDB'], 'FLUSHDB needs confirmation:'],
      [['KEYS', '*'], 'KEYS needs confirmation:'],
      [['CONFIG', 'SET', 'maxmemory', '0'], 'CONFIG SET needs confirmation:']
    ] as const) {
      let caught: unknown;
      try {
        guardRedisCommands([args], {
          readOnly: false,
          confirmDangerous: true
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ code: 'ECONFIRM' });
      expect((caught as Error).message).toContain(expectedPrefix);
    }
  });

  it('allows confirm-list commands when confirmed is true', () => {
    expect(() =>
      guardRedisCommands([['FLUSHDB'], ['KEYS', '*'], ['CONFIG', 'SET', 'timeout', '0']], {
        readOnly: false,
        confirmDangerous: true,
        confirmed: true
      })
    ).not.toThrow();
  });

  it('allows confirm-list commands when confirmDangerous is off', () => {
    expect(() =>
      guardRedisCommands([['FLUSHDB'], ['KEYS', '*'], ['CONFIG', 'SET', 'timeout', '0']], {
        readOnly: false,
        confirmDangerous: false
      })
    ).not.toThrow();
  });

  it('covers MULTI blocks for both read-only and ECONFIRM enforcement', () => {
    expect(() =>
      guardRedisCommands([['MULTI'], ['GET', 'a'], ['DBSIZE'], ['EXEC']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).not.toThrow();

    expect(() =>
      guardRedisCommands([['MULTI'], ['GET', 'a'], ['SET', 'b', '1'], ['EXEC']], {
        readOnly: true,
        confirmDangerous: true
      })
    ).toThrowError(expect.objectContaining({ code: 'REDIS_READ_ONLY' }));

    expect(() =>
      guardRedisCommands([['MULTI'], ['SET', 'a', '1'], ['FLUSHDB'], ['EXEC']], {
        readOnly: false,
        confirmDangerous: true
      })
    ).toThrowError(expect.objectContaining({ code: 'ECONFIRM' }));

    expect(() =>
      guardRedisCommands([['MULTI'], ['SET', 'a', '1'], ['FLUSHDB'], ['EXEC']], {
        readOnly: false,
        confirmDangerous: true,
        confirmed: true
      })
    ).not.toThrow();
  });

  it('allows SUBSCRIBE/PSUBSCRIBE/UNSUBSCRIBE on read-only connections but refuses PUBLISH', () => {
    expect(() =>
      guardRedisCommands(
        [
          ['SUBSCRIBE', 'news'],
          ['PSUBSCRIBE', 'events:*'],
          ['UNSUBSCRIBE', 'news'],
          ['PUNSUBSCRIBE', 'events:*'],
          ['PUBSUB', 'CHANNELS'],
          ['PUBSUB', 'NUMSUB', 'news']
        ],
        { readOnly: true, confirmDangerous: true }
      )
    ).not.toThrow();

    expect(() =>
      guardRedisCommands([['PUBLISH', 'news', 'hello']], {
        readOnly: true,
        confirmDangerous: false
      })
    ).toThrowError(expect.objectContaining({ code: 'REDIS_READ_ONLY' }));
  });
});

describe('worker isReadOnly', () => {
  it('returns true only when config.redisOptions.readOnly is true', () => {
    const base = { id: 'c1', dialect: 'redis' } as ConnectionConfig;
    expect(isReadOnly?.(base)).toBe(false);
    expect(isReadOnly?.({ ...base, redisOptions: { readOnly: false } })).toBe(false);
    expect(isReadOnly?.({ ...base, redisOptions: { readOnly: true } })).toBe(true);
  });
});
