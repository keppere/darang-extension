// ──────────────────────────────────────────────
// indexChanges.store.ts: the index changes each open Indexes tab holds. Outside the tab's component, since the app unmounts
// tabs that were not used for a while, and since the Schema tab adds an index here. In memory only.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import {
  indexChangesReducer,
  NO_INDEX_CHANGES,
  type IndexChanges,
  type IndexChangesAction
} from '@ext/dialect-mongodb/shared/indexChanges';

const useChangesStore = create<Readonly<Record<string, IndexChanges | undefined>>>(() => ({}));

export const useIndexChanges = (tabId: string): IndexChanges =>
  useChangesStore(byTab => byTab[tabId]) ?? NO_INDEX_CHANGES;

export const indexChanges = (tabId: string): IndexChanges =>
  useChangesStore.getState()[tabId] ?? NO_INDEX_CHANGES;

export function changeIndexes(tabId: string, action: IndexChangesAction): void {
  useChangesStore.setState({ [tabId]: indexChangesReducer(indexChanges(tabId), action) });
}

export function forgetIndexChanges(tabId: string): void {
  useChangesStore.setState({ [tabId]: undefined });
}

export const subscribeIndexChanges = (listener: () => void): (() => void) =>
  useChangesStore.subscribe(listener);
