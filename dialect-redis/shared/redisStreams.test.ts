import { describe, expect, it } from 'vitest';
import {
  compareStreamIds,
  isRedisStreamTailMessage,
  parseStreamActionRequest,
  parseStreamPendingRequest,
  parseStreamTailCloseRequest,
  parseStreamTailOpenRequest,
  REDIS_STREAM_IDS_MAX
} from './redisStreams';

const b64 = (value: string) => Buffer.from(value).toString('base64');
const base = { database: 0, key: b64('s') };

describe('stream request checks', () => {
  it('accepts each action and keeps only its fields', () => {
    expect(
      parseStreamActionRequest({
        ...base,
        action: { kind: 'ack', group: b64('g'), ids: ['1-0', '2'], extra: 1 }
      })
    ).toEqual({ ...base, action: { kind: 'ack', group: b64('g'), ids: ['1-0', '2'] } });
    expect(
      parseStreamActionRequest({
        ...base,
        action: { kind: 'groupCreate', group: b64('g'), id: '$', mkstream: true }
      }).action
    ).toEqual({ kind: 'groupCreate', group: b64('g'), id: '$', mkstream: true });
    expect(
      parseStreamActionRequest({
        ...base,
        action: { kind: 'trim', strategy: 'maxlen', threshold: '10', approximate: true }
      }).action
    ).toEqual({ kind: 'trim', strategy: 'maxlen', threshold: '10', approximate: true });
    expect(
      parseStreamActionRequest({
        ...base,
        action: {
          kind: 'autoclaim',
          group: b64('g'),
          consumer: b64('c'),
          minIdleMs: 0,
          start: '0-0',
          count: 5
        }
      }).action.kind
    ).toBe('autoclaim');
  });

  it('refuses bad ids, names, counts and kinds', () => {
    const bad = [
      { kind: 'ack', group: b64('g'), ids: [] },
      {
        kind: 'ack',
        group: b64('g'),
        ids: Array.from({ length: REDIS_STREAM_IDS_MAX + 1 }, () => '1-0')
      },
      { kind: 'ack', group: b64('g'), ids: ['1-0 DEL x'] },
      { kind: 'ack', group: '', ids: ['1-0'] },
      { kind: 'ack', group: 'not base64!', ids: ['1-0'] },
      { kind: 'claim', group: b64('g'), consumer: b64('c'), minIdleMs: -1, ids: ['1-0'] },
      {
        kind: 'autoclaim',
        group: b64('g'),
        consumer: b64('c'),
        minIdleMs: 0,
        start: '0-0',
        count: 0
      },
      { kind: 'groupCreate', group: b64('g'), id: '+', mkstream: false },
      { kind: 'groupCreate', group: b64('g'), id: '$' },
      { kind: 'trim', strategy: 'maxlen', threshold: '1-0', approximate: false },
      { kind: 'trim', strategy: 'top', threshold: '1', approximate: false },
      { kind: 'flush' }
    ];
    for (const action of bad) {
      expect(() => parseStreamActionRequest({ ...base, action })).toThrow(/Invalid Redis request/);
    }
  });

  it('checks pending pages', () => {
    expect(
      parseStreamPendingRequest({ ...base, group: b64('g'), count: 10, after: '3-0', minIdleMs: 5 })
    ).toEqual({
      ...base,
      group: b64('g'),
      count: 10,
      after: '3-0',
      minIdleMs: 5
    });
    expect(() => parseStreamPendingRequest({ ...base, group: b64('g'), count: 501 })).toThrow();
    expect(() =>
      parseStreamPendingRequest({ ...base, group: b64('g'), count: 1, after: '3' })
    ).toThrow();
  });

  it('checks tail open and close', () => {
    expect(parseStreamTailOpenRequest({ ...base, from: '$' }).from).toBe('$');
    expect(parseStreamTailOpenRequest({ ...base, from: '12-3' }).from).toBe('12-3');
    expect(() => parseStreamTailOpenRequest({ ...base, from: '>' })).toThrow();
    expect(() => parseStreamTailCloseRequest({ connectionId: 'c' })).toThrow();
    expect(parseStreamTailCloseRequest({ connectionId: 'c', streamId: 's', x: 1 })).toEqual({
      connectionId: 'c',
      streamId: 's'
    });
  });
});

describe('isRedisStreamTailMessage', () => {
  const bytes = { bytes: b64('a'), display: 'a', isUtf8: true };
  it('accepts batches of entries and ends, and nothing else', () => {
    expect(
      isRedisStreamTailMessage({
        kind: 'batch',
        seq: 1,
        dropped: 0,
        items: [{ id: '1-0', fields: [{ field: bytes, value: bytes }], receivedAt: 1 }]
      })
    ).toBe(true);
    expect(isRedisStreamTailMessage({ kind: 'end', error: 'gone' })).toBe(true);
    expect(
      isRedisStreamTailMessage({
        kind: 'batch',
        seq: 1,
        dropped: 0,
        items: [{ id: 'x', fields: [], receivedAt: 1 }]
      })
    ).toBe(false);
    expect(isRedisStreamTailMessage({ kind: 'ack', seq: 1 })).toBe(false);
  });
});

describe('compareStreamIds', () => {
  it('orders ids numerically past 2^53', () => {
    expect(compareStreamIds('9-0', '10-0')).toBeLessThan(0);
    expect(compareStreamIds('9007199254740993-0', '9007199254740992-5')).toBeGreaterThan(0);
    expect(compareStreamIds('5-2', '5-10')).toBeLessThan(0);
    expect(compareStreamIds('5-1', '5-1')).toBe(0);
  });
});
