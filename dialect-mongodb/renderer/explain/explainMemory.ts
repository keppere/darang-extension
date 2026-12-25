import type { ExplainState } from './explainState';

/**
 * What each open Explain tab was showing. The app unmounts tabs that were not used for a while, and a query that was
 * measured must not run again when one comes back. In memory only: a plan holds the values of the filter.
 */
const stateByTab = new Map<string, { askId: number; state: ExplainState }>();

export function rememberedExplain(tabId: string, askId: number): ExplainState | undefined {
  const remembered = stateByTab.get(tabId);
  return remembered?.askId === askId ? remembered.state : undefined;
}

export function rememberExplain(tabId: string, askId: number, state: ExplainState): void {
  stateByTab.set(tabId, { askId, state });
}

export function forgetExplain(tabId: string): void {
  stateByTab.delete(tabId);
}
