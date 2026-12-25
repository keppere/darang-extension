import { create } from 'zustand';
import type { RequestReference } from '@ext/http/shared/blocks/requestReference';
import type { ReplyList } from '@ext/http/shared/replyTable';

type Lists = readonly ReplyList[];

const NONE: Lists = [];

/** The lists in the last reply that a widget read, for its settings to offer. Paths and counts, in memory only. */
const useListsStore = create<{ lists: Readonly<Record<string, Lists>> }>(() => ({ lists: {} }));

const keyOf = ({ collectionId, requestId, environmentId }: RequestReference): string =>
  JSON.stringify([collectionId, requestId, environmentId]);

export const rememberLists = (reference: RequestReference, lists: Lists): void =>
  useListsStore.setState(state => ({ lists: { ...state.lists, [keyOf(reference)]: lists } }));

export const useKnownLists = (reference: RequestReference): Lists =>
  useListsStore(s => s.lists[keyOf(reference)] ?? NONE);
