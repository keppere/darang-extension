// ──────────────────────────────────────────────
// Pure reducer for the Redis Pub/Sub tab's form and panel state (R7 #483):
// subscribe form, publish form, active channels panel, hex-view toggles, and reconnect trigger.
// ──────────────────────────────────────────────

import type { RedisPubSubChannelInfo } from '@ext/dialect-redis/shared';

export type PubSubSubscribeMode = 'channel' | 'pattern' | 'shard';

export interface PubSubPublishFeedback {
  readonly kind: 'ok' | 'error';
  readonly text: string;
}

export interface PubSubFormState {
  readonly connectAttempt: number;
  readonly subInput: string;
  readonly subMode: PubSubSubscribeMode;
  readonly subBusy: boolean;
  readonly subError: string | undefined;
  readonly pubChannel: string;
  readonly pubPayload: string;
  /** Publish with `SPUBLISH` to a sharded channel. */
  readonly pubSharded: boolean;
  readonly pubBusy: boolean;
  readonly pubFeedback: PubSubPublishFeedback | undefined;
  readonly channelsFilter: string;
  readonly serverChannels: readonly RedisPubSubChannelInfo[];
  readonly channelsLoading: boolean;
  readonly channelsError: string | undefined;
  readonly hexIds: ReadonlySet<number>;
}

export type PubSubFormAction =
  | { readonly type: 'reconnect' }
  | { readonly type: 'setSubInput'; readonly value: string }
  | { readonly type: 'setSubMode'; readonly mode: PubSubSubscribeMode }
  | { readonly type: 'subStart' }
  | { readonly type: 'subDone'; readonly clearInput?: boolean }
  | { readonly type: 'subError'; readonly error: string }
  | { readonly type: 'clearSubError' }
  | { readonly type: 'setPubChannel'; readonly value: string }
  | { readonly type: 'setPubPayload'; readonly value: string }
  | { readonly type: 'setPubSharded'; readonly value: boolean }
  | { readonly type: 'pubStart' }
  | { readonly type: 'pubResult'; readonly feedback: PubSubPublishFeedback }
  | { readonly type: 'setChannelsFilter'; readonly value: string }
  | { readonly type: 'channelsStart' }
  | { readonly type: 'channelsLoaded'; readonly channels: readonly RedisPubSubChannelInfo[] }
  | { readonly type: 'channelsError'; readonly error: string }
  | { readonly type: 'toggleHex'; readonly id: number }
  | { readonly type: 'clearHex' };

export const INITIAL_PUBSUB_FORM_STATE: PubSubFormState = {
  connectAttempt: 0,
  subInput: '',
  subMode: 'channel',
  subBusy: false,
  subError: undefined,
  pubChannel: '',
  pubPayload: '',
  pubSharded: false,
  pubBusy: false,
  pubFeedback: undefined,
  channelsFilter: '',
  serverChannels: [],
  channelsLoading: false,
  channelsError: undefined,
  hexIds: new Set()
};

export function pubsubFormReducer(
  state: PubSubFormState,
  action: PubSubFormAction
): PubSubFormState {
  switch (action.type) {
    case 'reconnect':
      return { ...state, connectAttempt: state.connectAttempt + 1 };

    case 'setSubInput':
      return { ...state, subInput: action.value };

    case 'setSubMode':
      return { ...state, subMode: action.mode };

    case 'setPubSharded':
      return { ...state, pubSharded: action.value };

    case 'subStart':
      return { ...state, subBusy: true, subError: undefined };

    case 'subDone':
      return {
        ...state,
        subBusy: false,
        ...(action.clearInput ? { subInput: '' } : {})
      };

    case 'subError':
      return { ...state, subBusy: false, subError: action.error };

    case 'clearSubError':
      return { ...state, subError: undefined };

    case 'setPubChannel':
      return { ...state, pubChannel: action.value };

    case 'setPubPayload':
      return { ...state, pubPayload: action.value };

    case 'pubStart':
      return { ...state, pubBusy: true, pubFeedback: undefined };

    case 'pubResult':
      return { ...state, pubBusy: false, pubFeedback: action.feedback };

    case 'setChannelsFilter':
      return { ...state, channelsFilter: action.value };

    case 'channelsStart':
      return { ...state, channelsLoading: true, channelsError: undefined };

    case 'channelsLoaded':
      return { ...state, channelsLoading: false, serverChannels: action.channels };

    case 'channelsError':
      return { ...state, channelsLoading: false, channelsError: action.error };

    case 'toggleHex': {
      const next = new Set(state.hexIds);
      if (next.has(action.id)) next.delete(action.id);
      else next.add(action.id);
      return { ...state, hexIds: next };
    }

    case 'clearHex':
      return state.hexIds.size === 0 ? state : { ...state, hexIds: new Set() };

    default:
      return action satisfies never;
  }
}
