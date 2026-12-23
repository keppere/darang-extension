import { describe, expect, it } from 'vitest';
import type { RedisPubSubMessage } from '@ext/dialect-redis/shared';
import {
  formatBase64AsHex,
  INITIAL_PUBSUB_LOG_STATE,
  PUBSUB_LOG_CAP,
  pubsubLogReducer
} from './pubsubLog';

function makeMessage(index: number): RedisPubSubMessage {
  return {
    channel: { bytes: 'bmV3cw==', display: 'news', isUtf8: true },
    payload: { bytes: 'aGk=', display: `msg-${index}`, isUtf8: true },
    size: 5,
    receivedAt: 1700000000000 + index
  };
}

describe('pubsubLogReducer', () => {
  it('appends batches, caps at 2,000 entries dropping oldest, and accumulates worker + UI drops', () => {
    let state = pubsubLogReducer(INITIAL_PUBSUB_LOG_STATE, { type: 'opened', streamId: 's1' });
    expect(state.status).toBe('open');

    const batch1 = Array.from({ length: 1_500 }, (_, i) => makeMessage(i));
    state = pubsubLogReducer(state, { type: 'batch', items: batch1, dropped: 7 });
    expect(state.entries).toHaveLength(1_500);
    expect(state.dropped).toBe(7);

    const batch2 = Array.from({ length: 800 }, (_, i) => makeMessage(1_500 + i));
    state = pubsubLogReducer(state, { type: 'batch', items: batch2, dropped: 3 });
    expect(state.entries).toHaveLength(PUBSUB_LOG_CAP);
    // 1500 + 800 = 2300 -> 300 oldest evicted + 7 + 3 worker drops = 310.
    expect(state.dropped).toBe(310);
    expect(state.entries[0]?.payload.display).toBe('msg-300');
    expect(state.entries.at(-1)?.payload.display).toBe('msg-2299');
    expect(state.totalReceived).toBe(2_300);
  });

  it('stops appending while paused, tracks skipped count and worker drops, and clears cleanly', () => {
    let state = pubsubLogReducer(INITIAL_PUBSUB_LOG_STATE, { type: 'opened', streamId: 's1' });
    state = pubsubLogReducer(state, { type: 'batch', items: [makeMessage(1)], dropped: 0 });
    state = pubsubLogReducer(state, { type: 'togglePause' });
    expect(state.paused).toBe(true);

    state = pubsubLogReducer(state, {
      type: 'batch',
      items: [makeMessage(2), makeMessage(3)],
      dropped: 4
    });
    expect(state.entries).toHaveLength(1);
    expect(state.skippedWhilePaused).toBe(2);
    expect(state.dropped).toBe(4);
    expect(state.totalReceived).toBe(3);

    state = pubsubLogReducer(state, { type: 'clear' });
    expect(state.entries).toHaveLength(0);
    expect(state.dropped).toBe(0);
    expect(state.skippedWhilePaused).toBe(0);
    expect(state.paused).toBe(true);
  });

  it('tracks subscriptions and ended states', () => {
    let state = pubsubLogReducer(INITIAL_PUBSUB_LOG_STATE, {
      type: 'subscriptions',
      channels: ['a', 'b'],
      patterns: ['p:*']
    });
    expect(state.channels).toEqual(['a', 'b']);
    expect(state.patterns).toEqual(['p:*']);

    state = pubsubLogReducer(state, { type: 'ended', error: 'connection lost' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('connection lost');

    state = pubsubLogReducer(state, { type: 'ended' });
    expect(state.status).toBe('closed');
    expect(state.error).toBeUndefined();
  });
});

describe('formatBase64AsHex', () => {
  it('formats binary bytes as hex pairs and truncates past maxBytes', () => {
    // 0xff 0x00 0x0a -> "/wAK"
    expect(formatBase64AsHex('/wAK')).toBe('ff 00 0a');
    expect(formatBase64AsHex('/wAK', 2)).toBe('ff 00 …');
    expect(formatBase64AsHex('')).toBe('');
  });
});
