import { describe, it, expect } from 'vitest';
import {
  DEFAULT_REDIS_KEY_DELIMITER,
  MAX_REDIS_KEY_DELIMITER_LENGTH,
  isRedisReadOnly,
  redisConfirmDangerous,
  redisConnectionMode,
  redisKeyDelimiter,
  redisModePatch,
  sanitizeRedisKeyDelimiter,
  sanitizeRedisNetworkOptions
} from './redisConfig';

describe('redisConnectionMode', () => {
  it('is standalone unless Sentinel is chosen', () => {
    expect(redisConnectionMode({})).toBe('standalone');
    expect(redisConnectionMode({ redisOptions: { mode: 'standalone' } })).toBe('standalone');
    expect(redisConnectionMode({ redisOptions: { mode: 'sentinel' } })).toBe('sentinel');
  });
});

describe('safety flag helpers', () => {
  it('defaults readOnly to false and confirmDangerous to true', () => {
    expect(isRedisReadOnly(undefined)).toBe(false);
    expect(isRedisReadOnly({})).toBe(false);
    expect(isRedisReadOnly({ redisOptions: { readOnly: true } })).toBe(true);

    expect(redisConfirmDangerous(undefined)).toBe(true);
    expect(redisConfirmDangerous({})).toBe(true);
    expect(redisConfirmDangerous({ redisOptions: { confirmDangerous: true } })).toBe(true);
    expect(redisConfirmDangerous({ redisOptions: { confirmDangerous: false } })).toBe(false);
  });
});

describe('sanitizeRedisNetworkOptions', () => {
  it('drops every Redis option in standalone mode, so a stale sentinel password is not kept', () => {
    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: { mode: 'standalone', sentinelPassword: 'old', sentinelMasterName: 'm' }
      })
    ).toEqual({ redisOptions: undefined });
    expect(sanitizeRedisNetworkOptions({})).toEqual({ redisOptions: undefined });
  });

  it('preserves readOnly and confirmDangerous in standalone and Sentinel modes', () => {
    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: {
          mode: 'standalone',
          sentinelPassword: 'stale',
          readOnly: true,
          confirmDangerous: false
        }
      })
    ).toEqual({
      redisOptions: {
        readOnly: true,
        confirmDangerous: false
      }
    });

    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: {
          mode: 'sentinel',
          sentinelMasterName: ' mymaster ',
          readOnly: true,
          confirmDangerous: false
        }
      })
    ).toEqual({
      redisOptions: {
        mode: 'sentinel',
        sentinelMasterName: 'mymaster',
        readOnly: true,
        confirmDangerous: false
      }
    });
  });

  it('trims the Sentinel fields, keeps the password as typed and drops empty ones', () => {
    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: {
          mode: 'sentinel',
          sentinelMasterName: ' mymaster ',
          sentinelNodes: '  ',
          sentinelUser: '',
          sentinelPassword: ' p w ',
          addressMap: ' a:1=b:2 '
        }
      })
    ).toEqual({
      redisOptions: {
        mode: 'sentinel',
        sentinelMasterName: 'mymaster',
        sentinelPassword: ' p w ',
        addressMap: 'a:1=b:2'
      }
    });
  });
});

describe('redisModePatch', () => {
  it("moves a default port to the other mode's default and keeps a custom one", () => {
    expect(redisModePatch({ port: 6379 }, 'sentinel')).toEqual({
      redisOptions: { mode: 'sentinel' },
      port: 26379
    });
    expect(
      redisModePatch(
        { port: 26379, redisOptions: { mode: 'sentinel', sentinelMasterName: 'm' } },
        'standalone'
      )
    ).toEqual({
      redisOptions: { mode: 'standalone', sentinelMasterName: 'm' },
      port: 6379
    });
    expect(redisModePatch({ port: 26380 }, 'standalone')).toEqual({
      redisOptions: { mode: 'standalone' }
    });
    expect(redisModePatch({ port: 0 }, 'sentinel').port).toBe(26379);
  });
});

describe('keyDelimiter helpers', () => {
  it('defaults to colon, drops empty/default, keeps whitespace, and bounds to 8 chars', () => {
    expect(redisKeyDelimiter(undefined)).toBe(DEFAULT_REDIS_KEY_DELIMITER);
    expect(redisKeyDelimiter({})).toBe(':');
    expect(redisKeyDelimiter({ redisOptions: { keyDelimiter: '' } })).toBe(':');
    expect(redisKeyDelimiter({ redisOptions: { keyDelimiter: '/' } })).toBe('/');
    expect(redisKeyDelimiter({ redisOptions: { keyDelimiter: ' ' } })).toBe(' ');
    expect(sanitizeRedisKeyDelimiter(':')).toBeUndefined();
    expect(sanitizeRedisKeyDelimiter('')).toBeUndefined();
    expect(sanitizeRedisKeyDelimiter('1234567890')).toHaveLength(MAX_REDIS_KEY_DELIMITER_LENGTH);
    expect(sanitizeRedisKeyDelimiter('1234567890')).toBe('12345678');
  });

  it('persists non-default keyDelimiter in both standalone and sentinel modes', () => {
    expect(
      sanitizeRedisNetworkOptions({ redisOptions: { mode: 'standalone', keyDelimiter: '/' } })
    ).toEqual({ redisOptions: { keyDelimiter: '/' } });
    expect(
      sanitizeRedisNetworkOptions({ redisOptions: { mode: 'standalone', keyDelimiter: ':' } })
    ).toEqual({ redisOptions: undefined });
    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: { mode: 'sentinel', sentinelMasterName: 'm', keyDelimiter: '::' }
      })
    ).toEqual({ redisOptions: { mode: 'sentinel', sentinelMasterName: 'm', keyDelimiter: '::' } });
  });
});

describe('cluster mode', () => {
  it('reads the mode and keeps the seed nodes and address map, but no Sentinel fields', () => {
    expect(redisConnectionMode({ redisOptions: { mode: 'cluster' } })).toBe('cluster');
    expect(
      sanitizeRedisNetworkOptions({
        redisOptions: {
          mode: 'cluster',
          clusterNodes: ' node-2:7001 ',
          addressMap: '172.18.0.2:6379=127.0.0.1:17000',
          sentinelMasterName: 'mymaster',
          readOnly: true
        }
      })
    ).toEqual({
      redisOptions: {
        mode: 'cluster',
        clusterNodes: 'node-2:7001',
        addressMap: '172.18.0.2:6379=127.0.0.1:17000',
        readOnly: true
      }
    });
  });

  it('moves the port between the Sentinel and data defaults', () => {
    expect(redisModePatch({ port: 26379, redisOptions: { mode: 'sentinel' } }, 'cluster')).toEqual({
      redisOptions: { mode: 'cluster' },
      port: 6379
    });
    expect(redisModePatch({ port: 7000 }, 'cluster')).toEqual({
      redisOptions: { mode: 'cluster' }
    });
  });
});
