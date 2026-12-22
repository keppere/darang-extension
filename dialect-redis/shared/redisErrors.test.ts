import { describe, it, expect } from 'vitest';
import {
  classifyRedisConnectError,
  extractRedisErrorCode,
  normalizeRedisError,
  redisError
} from './redisErrors';

describe('extractRedisErrorCode', () => {
  it('extracts standard Redis protocol error prefixes', () => {
    expect(
      extractRedisErrorCode('NOAUTH HELLO must be called with the client already authenticated')
    ).toBe('NOAUTH');
    expect(
      extractRedisErrorCode('WRONGPASS invalid username-password pair or user is disabled.')
    ).toBe('WRONGPASS');
    expect(
      extractRedisErrorCode(
        "NOPERM User restricted has no permissions to run the 'config|get' command"
      )
    ).toBe('NOPERM');
    expect(extractRedisErrorCode('LOADING Redis is loading the dataset in memory')).toBe('LOADING');
    expect(extractRedisErrorCode("CROSSSLOT Keys in request don't hash to the same slot")).toBe(
      'CROSSSLOT'
    );
    expect(
      extractRedisErrorCode('WRONGTYPE Operation against a key holding the wrong kind of value')
    ).toBe('WRONGTYPE');
  });

  it('maps out-of-range database index errors to REDIS_INVALID_DB', () => {
    expect(extractRedisErrorCode('ERR DB index is out of range')).toBe('REDIS_INVALID_DB');
    expect(extractRedisErrorCode('ERR invalid DB index')).toBe('REDIS_INVALID_DB');
  });

  it('returns undefined for unrelated messages', () => {
    expect(extractRedisErrorCode('something went wrong')).toBeUndefined();
  });
});

describe('normalizeRedisError', () => {
  it('attaches Redis error token onto code-less Error instances', () => {
    const err = normalizeRedisError(
      new Error('WRONGPASS invalid username-password pair or user is disabled.')
    ) as Error & { code?: string };
    expect(err.code).toBe('WRONGPASS');
  });

  it('preserves existing Node network and TLS error codes', () => {
    const raw = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
    });
    const out = normalizeRedisError(raw) as Error & { code?: string };
    expect(out.code).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
  });

  it('wraps non-Error throwables cleanly', () => {
    const out = normalizeRedisError('NOAUTH Authentication required.') as Error & { code?: string };
    expect(out).toBeInstanceOf(Error);
    expect(out.code).toBe('NOAUTH');
  });
});

describe('classifyRedisConnectError', () => {
  it('maps NOAUTH, WRONGPASS and NOPERM to login', () => {
    expect(classifyRedisConnectError({ code: 'NOAUTH', message: 'NOAUTH required' })).toBe('login');
    expect(classifyRedisConnectError({ code: 'WRONGPASS', message: 'WRONGPASS invalid' })).toBe(
      'login'
    );
    expect(classifyRedisConnectError({ code: 'NOPERM', message: 'NOPERM denied' })).toBe('login');
    expect(classifyRedisConnectError({ message: 'NOAUTH Authentication required.' })).toBe('login');
  });

  it('maps the Sentinel tunnel refusal to the tunnel step and Sentinel setup errors to connect', () => {
    expect(classifyRedisConnectError({ code: 'REDIS_SENTINEL_TUNNEL', message: 'x' })).toBe(
      'tunnel'
    );
    expect(classifyRedisConnectError({ code: 'REDIS_SENTINEL_MASTER', message: 'x' })).toBe(
      'connect'
    );
    expect(classifyRedisConnectError({ code: 'REDIS_CONFIG', message: 'x' })).toBe('connect');
  });

  it('maps LOADING and cluster/server unavailability to connect', () => {
    expect(
      classifyRedisConnectError({
        code: 'LOADING',
        message: 'LOADING Redis is loading the dataset in memory'
      })
    ).toBe('connect');
    expect(
      classifyRedisConnectError({
        code: 'CLUSTERDOWN',
        message: 'CLUSTERDOWN Hash slot not served'
      })
    ).toBe('connect');
  });

  it('maps invalid DB index errors to database', () => {
    expect(
      classifyRedisConnectError({
        code: 'REDIS_INVALID_DB',
        message: 'ERR DB index is out of range'
      })
    ).toBe('database');
    expect(classifyRedisConnectError({ message: 'ERR invalid DB index' })).toBe('database');
  });

  it('returns undefined for unrecognized errors', () => {
    expect(classifyRedisConnectError({ message: 'unknown failure' })).toBeUndefined();
    expect(redisError('REDIS_UNSUPPORTED', 'not supported').code).toBe('REDIS_UNSUPPORTED');
  });
});
