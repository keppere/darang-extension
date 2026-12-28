// ──────────────────────────────────────────────
// askedFilters.store.ts: the filter another tab wants a Documents tab to show, until that tab has taken it.
// ──────────────────────────────────────────────

import { create } from 'zustand';

const useAskedStore = create<Readonly<Record<string, string | undefined>>>(() => ({}));

export const useAskedFilter = (tabId: string): string | undefined =>
  useAskedStore(byTab => byTab[tabId]);

export function askForFilter(tabId: string, filter: string): void {
  useAskedStore.setState({ [tabId]: filter });
}

export function forgetAskedFilter(tabId: string): void {
  useAskedStore.setState({ [tabId]: undefined });
}
