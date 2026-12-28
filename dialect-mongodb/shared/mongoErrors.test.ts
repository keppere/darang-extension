import { describe, expect, it } from 'vitest';
import { errorLogMessage } from '@shared/utils/errors';
import {
  classifyMongoConnectError,
  mongoError,
  normalizeMongoError,
  noUsableServer,
  signInFailure
} from './mongoErrors';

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

  it('names a numeric address once', () => {
    const reason = 'connect ECONNREFUSED 10.0.0.1:1';
    expect(noUsableServer([{ address: '10.0.0.1:1', reason }]).message).toBe(reason);
    expect(noUsableServer([{ address: '0.0.0.1:1', reason }]).message).toBe(`0.0.0.1:1: ${reason}`);
  });

  it('names every server that was tried, each with its reason', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:1'), {
      code: 'ECONNREFUSED'
    });
    const servers = new Map<string, object>([
      ['db:1', { error: refused }],
      ['db:2', { type: 'RSSecondary', error: null }],
      ['db:3', { type: 'Unknown', error: null }]
    ]);
    const selection = Object.assign(new Error('Server selection timed out after 10000 ms'), {
      name: 'MongoServerSelectionError',
      reason: { servers }
    });
    expect(normalizeMongoError(selection)).toMatchObject({
      code: 'ECONNREFUSED',
      message:
        'None of the servers could be used. db:1: connect ECONNREFUSED 10.0.0.1:1; db:2: it is a secondary; db:3: it did not answer in time'
    });
  });

  it('puts a wrong set name before a server that is down, and cuts a long list', () => {
    const down = { reason: 'connect ECONNREFUSED', code: 'ECONNREFUSED' };
    const wrong = { address: 'db:9', reason: 'other set', code: 'MONGO_REPLICA_SET' };
    expect(noUsableServer([{ address: 'db:1', ...down }, wrong])).toMatchObject({
      code: 'MONGO_REPLICA_SET'
    });
    const many = Array.from({ length: 7 }, (_, at) => ({ address: `db:${at}`, ...down }));
    expect(noUsableServer(many).message).toMatch(/db:4: connect ECONNREFUSED; and 2 more$/);
  });

  it('says where the server looked for the user', () => {
    expect(signInFailure('shop').message).toContain('is not defined in the database "shop"');
    expect(signInFailure('shop').message).toContain('Authentication database');
    expect(signInFailure('admin').message).toContain('in another database than "admin"');
    expect(errorLogMessage(signInFailure('shop'))).toBe('MongoDB error (AuthenticationFailed)');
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
    ['MONGO_REPLICA_SET', 'connect'],
    ['MONGO_TLS_REQUIRED', 'tls'],
    ['AuthenticationFailed', 'login'],
    ['ECONNREFUSED', undefined]
  ])('puts %s at %s', (code, step) => {
    expect(classifyMongoConnectError({ code, message: '' })).toBe(step);
  });
});
