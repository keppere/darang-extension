import { describe, expect, it } from 'vitest';
import { errorLogMessage } from '@shared/utils/errors';
import { classifyMongoConnectError, mongoError, normalizeMongoError } from './mongoErrors';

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

  it('knows a code that the driver left as a BSON number', () => {
    const raw = { _bsontype: 'Int32', value: 13, valueOf: () => 13 };
    expect(codeOf(Object.assign(new Error('x'), { code: raw, codeName: 'Unauthorized' }))).toBe(
      'Unauthorized'
    );
    expect(codeOf(Object.assign(new Error('x'), { code: raw }))).toBe('MONGO_13');
  });

  it('says what may be logged, which is never the message of the server', () => {
    const logged = (err: unknown) => errorLogMessage(normalizeMongoError(err));
    const named = (name: string, more: object) =>
      Object.assign(new Error('dup key: { email: "a@b.com" }'), { name }, more);
    expect(logged(named('MongoServerError', { code: 11000, codeName: 'DuplicateKey' }))).toBe(
      'MongoServerError (DuplicateKey)'
    );
    expect(logged(named('MongoNetworkError', { code: 'ECONNRESET' }))).toBe(
      'MongoNetworkError (ECONNRESET)'
    );
    expect(logged(named('MongoAPIError', {}))).toBe('MongoAPIError');
    expect(logged('a@b.com')).toBe('MongoDB error (MONGO_UNKNOWN)');
    expect(errorLogMessage(mongoError('MONGO_SYNTAX', '"a@b.com" is not'))).toBe(
      'MongoDB error (MONGO_SYNTAX)'
    );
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
