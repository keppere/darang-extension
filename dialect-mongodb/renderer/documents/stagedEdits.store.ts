// ──────────────────────────────────────────────
// stagedEdits.store.ts: what each open Documents tab has staged. Outside the tab's component, since the app unmounts
// tabs that were not used for a while; in memory only, since a document can hold personal data.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import {
  NO_STAGED_EDITS,
  stagedReducer,
  type StagedAction,
  type StagedState
} from '@ext/dialect-mongodb/shared/stagedEdits';

const useStagedEditsStore = create<Readonly<Record<string, StagedState | undefined>>>(() => ({}));

export function useStagedEdits(tabId: string): StagedState {
  return useStagedEditsStore(byTab => byTab[tabId] ?? NO_STAGED_EDITS);
}

export function stagedEdits(tabId: string): StagedState {
  return useStagedEditsStore.getState()[tabId] ?? NO_STAGED_EDITS;
}

export function dispatchStaged(tabId: string, action: StagedAction): void {
  const before = stagedEdits(tabId);
  const after = stagedReducer(before, action);
  // The answer to a save of a tab that was closed since changes nothing, and must not bring its state back.
  if (after !== before) useStagedEditsStore.setState({ [tabId]: after });
}

export function forgetStagedEdits(tabId: string): void {
  useStagedEditsStore.setState({ [tabId]: undefined });
}

export const subscribeStagedEdits = (listener: () => void): (() => void) =>
  useStagedEditsStore.subscribe(listener);
