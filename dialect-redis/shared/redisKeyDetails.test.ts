import { describe, expect, it } from 'vitest';
import { parseKeyDetailsRequest, REDIS_KEY_DETAILS_MAX } from './redisKeyDetails';

describe('parseKeyDetailsRequest', () => {
  it('keeps the database, the keys and each column once', () => {
    expect(
      parseKeyDetailsRequest({ database: 1, keys: ['YQ=='], columns: ['ttl', 'type', 'ttl'], x: 1 })
    ).toEqual({ database: 1, keys: ['YQ=='], columns: ['ttl', 'type'] });
  });

  it('refuses too many keys, a key that is not base64 and an unknown or missing column', () => {
    const req = { database: 0, keys: ['YQ=='], columns: ['type'] };
    const keys = new Array(REDIS_KEY_DETAILS_MAX + 1).fill('YQ==');
    expect(() => parseKeyDetailsRequest({ ...req, keys })).toThrow(/at most 500/);
    expect(() => parseKeyDetailsRequest({ ...req, keys: ['!'] })).toThrow(/base64/);
    expect(() => parseKeyDetailsRequest({ ...req, columns: ['name'] })).toThrow(/columns/);
    expect(() => parseKeyDetailsRequest({ ...req, columns: [] })).toThrow(/columns/);
  });
});
