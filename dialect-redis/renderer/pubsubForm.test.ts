import { describe, expect, it } from 'vitest';
import { INITIAL_PUBSUB_FORM_STATE, pubsubFormReducer } from './pubsubForm';

describe('pubsubFormReducer', () => {
  it('handles subscribe form lifecycle and clears input only when requested', () => {
    let state = pubsubFormReducer(INITIAL_PUBSUB_FORM_STATE, {
      type: 'setSubInput',
      value: 'events:*'
    });
    state = pubsubFormReducer(state, { type: 'setSubMode', mode: 'pattern' });
    state = pubsubFormReducer(state, { type: 'subStart' });
    expect(state).toMatchObject({
      subInput: 'events:*',
      subMode: 'pattern',
      subBusy: true,
      subError: undefined
    });

    state = pubsubFormReducer(state, { type: 'subError', error: 'NOPERM' });
    expect(state).toMatchObject({ subBusy: false, subError: 'NOPERM', subInput: 'events:*' });

    state = pubsubFormReducer(state, { type: 'subStart' });
    state = pubsubFormReducer(state, { type: 'subDone', clearInput: true });
    expect(state).toMatchObject({ subBusy: false, subError: undefined, subInput: '' });
  });

  it('handles publish lifecycle, active channels panel, hex toggles, and reconnect attempts', () => {
    let state = pubsubFormReducer(INITIAL_PUBSUB_FORM_STATE, {
      type: 'setPubChannel',
      value: 'news'
    });
    state = pubsubFormReducer(state, { type: 'setPubPayload', value: 'hello' });
    state = pubsubFormReducer(state, { type: 'pubStart' });
    expect(state.pubBusy).toBe(true);

    state = pubsubFormReducer(state, {
      type: 'pubResult',
      feedback: { kind: 'ok', text: 'Published to 2 subscribers.' }
    });
    expect(state).toMatchObject({
      pubBusy: false,
      pubFeedback: { kind: 'ok', text: 'Published to 2 subscribers.' }
    });

    state = pubsubFormReducer(state, { type: 'setChannelsFilter', value: 'news*' });
    state = pubsubFormReducer(state, { type: 'channelsStart' });
    state = pubsubFormReducer(state, {
      type: 'channelsLoaded',
      channels: [{ name: 'news', subscribers: 2 }]
    });
    expect(state).toMatchObject({
      channelsFilter: 'news*',
      channelsLoading: false,
      serverChannels: [{ name: 'news', subscribers: 2 }]
    });

    state = pubsubFormReducer(state, { type: 'channelsError', error: 'timeout' });
    expect(state.channelsError).toBe('timeout');

    state = pubsubFormReducer(state, { type: 'toggleHex', id: 42 });
    expect(state.hexIds.has(42)).toBe(true);
    state = pubsubFormReducer(state, { type: 'toggleHex', id: 42 });
    expect(state.hexIds.has(42)).toBe(false);
    state = pubsubFormReducer(state, { type: 'toggleHex', id: 7 });
    state = pubsubFormReducer(state, { type: 'clearHex' });
    expect(state.hexIds.size).toBe(0);

    state = pubsubFormReducer(state, { type: 'reconnect' });
    expect(state.connectAttempt).toBe(1);
  });
});
