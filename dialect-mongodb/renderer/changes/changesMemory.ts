import type { ChangesState } from './changesState';

/**
 * What each open Changes tab was showing. The app unmounts tabs that were not used for a while, which ends their stream;
 * one that comes back goes on from its last position. In memory only: changes hold the users' data.
 */
const stateByTab = new Map<string, ChangesState>();

export function rememberedChanges(tabId: string): ChangesState | undefined {
  return stateByTab.get(tabId);
}

export function rememberChanges(tabId: string, state: ChangesState): void {
  stateByTab.set(tabId, state);
}

export function forgetChanges(tabId: string): void {
  stateByTab.delete(tabId);
}
