import { describe, expect, it } from 'vitest';
import {
  isRedisPubSubPortHandoff,
  isRedisPubSubStreamMessage,
  parsePubSubChannelsRequest,
  parsePubSubCloseRequest,
  parsePubSubOpenRequest,
  parsePubSubPublishRequest,
  parsePubSubSubRequest,
  REDIS_PUBSUB_MAX_PAYLOAD_BYTES,
  REDIS_PUBSUB_MAX_TARGET_BYTES,
  REDIS_PUBSUB_MAX_TARGETS
} from './redisPubsub';

describe('redisPubsub request validators', () => {
  it('validates open and close requests', () => {
    expect(parsePubSubOpenRequest({ database: 0 })).toEqual({ database: 0 });
    expect(() => parsePubSubOpenRequest({ database: -1 })).toThrowError(
      expect.objectContaining({ code: 'EINVAL' })
    );
    expect(() => parsePubSubOpenRequest({ database: 1_000_001 })).toThrowError(
      expect.objectContaining({ code: 'EINVAL' })
    );

    expect(parsePubSubCloseRequest({ connectionId: 'c1', streamId: 's1' })).toEqual({
      connectionId: 'c1',
      streamId: 's1'
    });
    expect(() => parsePubSubCloseRequest({ connectionId: 'c1', streamId: '' })).toThrowError(
      expect.objectContaining({ code: 'EINVAL' })
    );
  });

  it('enforces target count (<= 100) and byte length (<= 1 KiB) on subscribe/unsubscribe', () => {
    expect(
      parsePubSubSubRequest({ streamId: 's1', channels: ['news'], patterns: ['events:*'] })
    ).toEqual({
      streamId: 's1',
      channels: ['news'],
      patterns: ['events:*']
    });

    expect(() => parsePubSubSubRequest({ streamId: 's1' })).toThrowError(
      expect.objectContaining({ code: 'EINVAL' })
    );

    const fifty = Array.from({ length: 50 }, (_, i) => `c${i}`);
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `p${i}*`);
    expect(() =>
      parsePubSubSubRequest({ streamId: 's1', channels: fifty, patterns: fiftyOne })
    ).toThrow(/at most 100/);

    expect(
      parsePubSubSubRequest({
        streamId: 's1',
        channels: Array.from({ length: REDIS_PUBSUB_MAX_TARGETS }, (_, i) => `c${i}`)
      }).channels
    ).toHaveLength(REDIS_PUBSUB_MAX_TARGETS);

    const longChannel = 'a'.repeat(REDIS_PUBSUB_MAX_TARGET_BYTES + 1);
    expect(() => parsePubSubSubRequest({ streamId: 's1', channels: [longChannel] })).toThrow(
      /1024 bytes/
    );

    // Multi-byte UTF-8 characters count by byte length, not JS string length.
    const multiByteOver = '€'.repeat(342); // 342 * 3 = 1026 bytes > 1024
    expect(() => parsePubSubSubRequest({ streamId: 's1', patterns: [multiByteOver] })).toThrow(
      /1024 bytes/
    );
  });

  it('validates publish requests and enforces the 1 MiB payload cap', () => {
    expect(parsePubSubPublishRequest({ database: 2, channel: 'news', payload: 'hi' })).toEqual({
      database: 2,
      channel: 'news',
      payload: 'hi'
    });

    expect(
      parsePubSubPublishRequest({
        database: 0,
        channel: 'bin',
        payload: 'AQID',
        payloadEncoding: 'base64'
      })
    ).toEqual({
      database: 0,
      channel: 'bin',
      payload: 'AQID',
      payloadEncoding: 'base64'
    });

    const tooLarge = 'x'.repeat(REDIS_PUBSUB_MAX_PAYLOAD_BYTES + 1);
    expect(() =>
      parsePubSubPublishRequest({ database: 0, channel: 'news', payload: tooLarge })
    ).toThrowError(expect.objectContaining({ code: 'EINVAL' }));

    expect(() =>
      parsePubSubPublishRequest({
        database: 0,
        channel: 'bin',
        payload: 'not-base64!!!',
        payloadEncoding: 'base64'
      })
    ).toThrowError(expect.objectContaining({ code: 'EINVAL' }));
  });

  it('validates PUBSUB CHANNELS requests', () => {
    expect(parsePubSubChannelsRequest({ database: 0, pattern: 'news:*' })).toEqual({
      database: 0,
      pattern: 'news:*'
    });
    expect(parsePubSubChannelsRequest({ database: 0, pattern: '' })).toEqual({ database: 0 });
    expect(() =>
      parsePubSubChannelsRequest({
        database: 0,
        pattern: 'a'.repeat(REDIS_PUBSUB_MAX_TARGET_BYTES + 1)
      })
    ).toThrowError(expect.objectContaining({ code: 'EINVAL' }));
  });
});

describe('redisPubsub port message validators', () => {
  const sampleItem = {
    channel: { bytes: 'bmV3cw==', display: 'news', isUtf8: true },
    payload: { bytes: 'aGk=', display: 'hi', isUtf8: true },
    size: 2,
    receivedAt: 1700000000000
  };

  it('accepts valid batch, end, and handoff payloads and rejects malformed ones', () => {
    expect(
      isRedisPubSubStreamMessage({ kind: 'batch', seq: 1, items: [sampleItem], dropped: 0 })
    ).toBe(true);
    expect(isRedisPubSubStreamMessage({ kind: 'end', error: 'closed', errorCode: 'NOAUTH' })).toBe(
      true
    );
    expect(isRedisPubSubStreamMessage({ kind: 'batch', seq: 0, items: [], dropped: 0 })).toBe(
      false
    );
    expect(
      isRedisPubSubStreamMessage({ kind: 'batch', seq: 1, items: [{ bad: true }], dropped: 0 })
    ).toBe(false);
    expect(isRedisPubSubStreamMessage({ kind: 'unknown' })).toBe(false);
    expect(isRedisPubSubStreamMessage(null)).toBe(false);

    expect(isRedisPubSubPortHandoff({ requestId: 'r1', streamId: 's1' })).toBe(true);
    expect(isRedisPubSubPortHandoff({ requestId: '', streamId: 's1' })).toBe(false);
    expect(isRedisPubSubPortHandoff(null)).toBe(false);
  });
});
