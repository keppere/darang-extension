import { describe, expect, it } from 'vitest';
import { classifyMongoConnectError, normalizeMongoError } from './mongoErrors';

const codeOf = (err: unknown) => (normalizeMongoError(err) as { code?: string }).code;

describe('normalizeMongoError', () => {
  it('uses the name the server gives a code', () => {
    const err = Object.assign(new Error('Authentication failed.'), {
      code: 18,
      codeName: 'AuthenticationFailed'
    });
    expect(codeOf(err)).toBe('AuthenticationFailed');
    expect(codeOf(Object.assign(new Error('x'), { code: 59 }))).toBe('MONGO_59');
  });

  it('says why no server could be used, not that the wait ran out', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:1'), {
      code: 'ECONNREFUSED'
    });
    const network = Object.assign(new Error('network'), { cause: refused });
    const selection = Object.assign(new Error('Server selection timed out after 10000 ms'), {
      name: 'MongoServerSelectionError',
      reason: { servers: new Map([['db:1', { error: network }]]) }
    });
    expect(normalizeMongoError(selection)).toMatchObject({
      code: 'ECONNREFUSED',
      message: 'db:1: connect ECONNREFUSED 10.0.0.1:1'
    });
  });

  it('keeps an error that already has a text code, and wraps what is not an Error', () => {
    const err = Object.assign(new Error('x'), { code: 'ENOTFOUND' });
    expect(normalizeMongoError(err)).toBe(err);
    expect(normalizeMongoError('boom').message).toBe('boom');
  });
});

describe('classifyMongoConnectError', () => {
  it.each([
    ['MONGO_LOOKUP', 'resolve'],
    ['MONGO_TUNNEL', 'tunnel'],
    ['MONGO_UNREACHABLE', 'connect'],
    ['MONGO_TLS_REQUIRED', 'tls'],
    ['AuthenticationFailed', 'login'],
    ['ECONNREFUSED', undefined]
  ])('puts %s at %s', (code, step) => {
    expect(classifyMongoConnectError({ code, message: '' })).toBe(step);
  });
});
