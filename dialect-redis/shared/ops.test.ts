import { describe, expect, it } from 'vitest';
import {
  parseKeyRequest,
  parseKeyTypesRequest,
  parseReadValueRequest,
  parseScanRequest,
  valueCursor
} from './ops';

describe('Redis op request checks', () => {
  it('keeps the fields of a valid SCAN request and drops anything else', () => {
    expect(
      parseScanRequest({
        connectionId: 'c',
        database: 2,
        match: 'user:*',
        type: 'ReJSON-RL',
        cursor: { standalone: '18446744073709551615' },
        pageKeys: 500,
        budgetMs: 200
      })
    ).toEqual({
      database: 2,
      match: 'user:*',
      type: 'ReJSON-RL',
      cursor: { standalone: '18446744073709551615' },
      pageKeys: 500,
      budgetMs: 200
    });
  });

  it.each([
    [{ database: -1 }],
    [{ database: 1.5 }],
    [{ database: 0, cursor: { standalone: 12 } }],
    [{ database: 0, cursor: { standalone: '-1' } }],
    [{ database: 0, type: 'string; FLUSHALL' }],
    [{ database: 0, pageKeys: 0 }],
    [{ database: 0, budgetMs: 60_000 }],
    ['not an object']
  ])('refuses %j', req => {
    expect(() => parseScanRequest(req)).toThrow(/Invalid Redis request/);
  });

  it('takes keys only as base64 bytes', () => {
    expect(parseKeyRequest({ database: 0, key: '/wA=' })).toEqual({ database: 0, key: '/wA=' });
    expect(() => parseKeyRequest({ database: 0, key: 'not base64!' })).toThrow(/base64/);
    expect(() => parseKeyTypesRequest({ database: 0, keys: new Array(1001).fill('YQ==') })).toThrow(
      /at most 1000/
    );
  });

  it('takes a value cursor as a SCAN cursor, an offset or a stream id', () => {
    expect(
      parseReadValueRequest({ database: 0, key: 'YQ==', cursor: '1700000000000-3' })
    ).toMatchObject({
      cursor: '1700000000000-3'
    });
    expect(() => parseReadValueRequest({ database: 0, key: 'YQ==', cursor: '+' })).toThrow(
      /cursor/
    );
    expect(() => parseReadValueRequest({ database: 0, key: 'YQ==', count: 5000 })).toThrow(/count/);
  });
});

describe('canonical base64 keys', () => {
  it.each(['', 'YQ==', 'YWI=', 'YWJj', '/w+A'])('accepts %j', key => {
    expect(parseKeyRequest({ database: 0, key }).key).toBe(key);
  });

  it.each(['YQ', 'Y===', 'YQ==YQ==', 'YW=j', '=YWJ', 'YQ=\n'])('refuses %j', key => {
    expect(() => parseKeyRequest({ database: 0, key })).toThrow(/base64/);
  });
});

describe('valueCursor', () => {
  it('reads each type’s cursor in its own shape', () => {
    expect(valueCursor('scan', '18446744073709551615')).toBe('18446744073709551615');
    expect(valueCursor('offset', '200')).toBe(200);
    expect(valueCursor('offset', undefined)).toBe(0);
    expect(valueCursor('stream-id', '1700000000000-3')).toBe('1700000000000-3');
  });

  it.each([
    ['offset', '1700000000000-3'],
    ['offset', '9007199254740993'],
    ['scan', '1-1'],
    ['stream-id', '42']
  ] as const)('refuses a %s cursor of %j with EINVAL', (kind, cursor) => {
    expect(() => valueCursor(kind, cursor)).toThrow(expect.objectContaining({ code: 'EINVAL' }));
  });
});
