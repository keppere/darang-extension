import { describe, expect, it } from 'vitest';
import {
  isRedisScore,
  isRedisTtlMs,
  parseCreateKeyRequest,
  parseSaveKeyRequest,
  parseValueEdit,
  REDIS_EDIT_MAX_ITEMS,
  REDIS_MAX_TTL_MS
} from './redisEdits';

const b64 = (text: string) => Buffer.from(text).toString('base64');
const KEY = b64('k');

function einval(run: () => unknown): void {
  expect(run).toThrow(expect.objectContaining({ code: 'EINVAL' }));
}

describe('parseValueEdit', () => {
  it('accepts each edit the key browser makes', () => {
    const edits = [
      { kind: 'string.set', value: b64('v'), expected: b64('o') },
      { kind: 'hash.set', field: b64('f'), value: b64('v'), expected: null },
      { kind: 'hash.delete', field: b64('f'), expected: b64('v') },
      {
        kind: 'hash.rename',
        field: b64('f'),
        newField: b64('g'),
        value: b64('w'),
        expected: b64('v')
      },
      { kind: 'list.set', index: '3', value: b64('v'), expected: b64('o') },
      { kind: 'list.push', side: 'head', values: [b64('a')] },
      { kind: 'list.remove', index: '0', expected: b64('a') },
      { kind: 'set.add', members: [b64('m')] },
      { kind: 'set.remove', member: b64('m') },
      { kind: 'zset.set', member: b64('m'), score: '+inf', expected: '1' },
      { kind: 'zset.remove', member: b64('m'), expected: '1.5e3' },
      { kind: 'stream.add', fields: [{ field: b64('f'), value: b64('v') }] },
      { kind: 'stream.delete', id: '1700000000000-0' },
      { kind: 'json.set', path: '$.a', value: '{"b":1}', expected: '[1]' }
    ];
    for (const edit of edits) expect(parseValueEdit(edit)).toEqual(edit);
  });

  it('allows an empty value (Redis stores empty strings)', () => {
    expect(parseValueEdit({ kind: 'string.set', value: '', expected: b64('x') })).toMatchObject({
      value: ''
    });
  });

  it('refuses unknown kinds, non-base64 bytes and bad numbers', () => {
    einval(() => parseValueEdit({ kind: 'string.del' }));
    einval(() => parseValueEdit({ kind: 'string.set', value: 'not base64!', expected: '' }));
    einval(() => parseValueEdit({ kind: 'list.set', index: '1.5', value: '', expected: '' }));
    einval(() => parseValueEdit({ kind: 'list.set', index: '00', value: '', expected: '' }));
    einval(() => parseValueEdit({ kind: 'zset.set', member: '', score: 'NaN', expected: null }));
    einval(() => parseValueEdit({ kind: 'zset.set', member: '', score: '1e999', expected: null }));
    einval(() => parseValueEdit({ kind: 'list.push', side: 'middle', values: [''] }));
    einval(() => parseValueEdit({ kind: 'set.add', members: [] }));
    einval(() =>
      parseValueEdit({ kind: 'set.add', members: Array(REDIS_EDIT_MAX_ITEMS + 1).fill('') })
    );
    einval(() => parseValueEdit({ kind: 'stream.delete', id: '*' }));
    einval(() => parseValueEdit({ kind: 'stream.add', fields: [] }));
    einval(() => parseValueEdit(null));
  });

  it('drops fields it does not know', () => {
    expect(
      parseValueEdit({ kind: 'set.remove', member: b64('m'), extra: 'ignored' })
    ).not.toHaveProperty('extra');
  });
});

describe('request parsers', () => {
  it('parseCreateKeyRequest needs a non-empty name and a valid TTL', () => {
    expect(
      parseCreateKeyRequest({
        database: 0,
        key: KEY,
        value: { type: 'string', value: b64('v') },
        ttlMs: '1000'
      })
    ).toEqual({ database: 0, key: KEY, value: { type: 'string', value: b64('v') }, ttlMs: '1000' });
    einval(() =>
      parseCreateKeyRequest({ database: 0, key: '', value: { type: 'string', value: '' } })
    );
    einval(() =>
      parseCreateKeyRequest({ database: 0, key: KEY, value: { type: 'json', value: '' } })
    );
    einval(() =>
      parseCreateKeyRequest({
        database: 0,
        key: KEY,
        value: { type: 'string', value: '' },
        ttlMs: '0'
      })
    );
  });

  it('parseSaveKeyRequest takes edits, an expiry and a new name together', () => {
    const save = {
      database: 0,
      key: KEY,
      type: 'set',
      edits: [{ kind: 'set.add', members: [b64('m')] }],
      ttlMs: null,
      newKey: b64('n')
    };
    expect(parseSaveKeyRequest({ ...save, connectionId: 'c' })).toEqual(save);
    expect(
      parseSaveKeyRequest({ database: 0, key: KEY, type: 'set', edits: [], ttlMs: '5' })
    ).toEqual({ database: 0, key: KEY, type: 'set', edits: [], ttlMs: '5' });
  });

  it('parseSaveKeyRequest refuses an edit for another type, the same name and an empty save', () => {
    const save = { database: 0, key: KEY, type: 'hash', edits: [], ttlMs: '5' };
    einval(() =>
      parseSaveKeyRequest({ ...save, edits: [{ kind: 'set.add', members: [b64('m')] }] })
    );
    einval(() => parseSaveKeyRequest({ ...save, newKey: KEY }));
    einval(() => parseSaveKeyRequest({ ...save, newKey: '' }));
    einval(() => parseSaveKeyRequest({ ...save, ttlMs: -5 }));
    einval(() => parseSaveKeyRequest({ ...save, ttlMs: undefined }));
    einval(() => parseSaveKeyRequest({ ...save, type: undefined }));
    einval(() => parseSaveKeyRequest({ ...save, edits: 'none' }));
  });
});

describe('parseSaveKeyRequest: edits about the same entry', () => {
  const save = (type: string, edits: unknown[]) => () =>
    parseSaveKeyRequest({ database: 0, key: KEY, type, edits });

  it('refuses two changes of one entry and two new entries with one name', () => {
    const remove = { kind: 'list.remove', index: '2', expected: b64('a') };
    einval(save('list', [remove, { ...remove }]));
    const add = { kind: 'hash.set', field: b64('f'), value: b64('v'), expected: null };
    einval(save('hash', [add, { ...add, value: b64('w') }]));
    // The name of a removed field can be used again.
    expect(
      save('hash', [add, { kind: 'hash.delete', field: b64('f'), expected: b64('v') }])
    ).not.toThrow();
  });
});

describe('isRedisScore and isRedisTtlMs', () => {
  it('accepts what Redis parses as a score', () => {
    for (const s of ['0', '-1', '1.5', '.5', '1e3', '-2.5E-3', 'inf', '+inf', '-inf', '+INF']) {
      expect(isRedisScore(s)).toBe(true);
    }
    for (const s of ['', 'abc', 'nan', '1e999', '1,5', '0x10']) {
      expect(isRedisScore(s)).toBe(false);
    }
  });

  it('accepts 1 ms to 100 years', () => {
    expect(isRedisTtlMs('1')).toBe(true);
    expect(isRedisTtlMs(String(REDIS_MAX_TTL_MS))).toBe(true);
    expect(isRedisTtlMs(String(REDIS_MAX_TTL_MS + 1))).toBe(false);
    expect(isRedisTtlMs('0')).toBe(false);
    expect(isRedisTtlMs('1.5')).toBe(false);
  });
});

describe('redisEditFailureCode', () => {
  it('tells a conflict and a taken name apart by the message that crosses IPC', async () => {
    const { redisEditFailureCode, REDIS_CONFLICT_MESSAGE, REDIS_KEY_EXISTS_MESSAGE } =
      await import('./redisEdits');
    expect(redisEditFailureCode(`Error: ${REDIS_CONFLICT_MESSAGE}`)).toBe('REDIS_CONFLICT');
    expect(redisEditFailureCode(REDIS_KEY_EXISTS_MESSAGE)).toBe('REDIS_EXISTS');
    expect(redisEditFailureCode('NOPERM this user has no permissions')).toBeUndefined();
  });
});
