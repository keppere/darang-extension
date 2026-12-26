// ──────────────────────────────────────────────
// validationDrafts.store.ts: the validation rules each open Schema tab is editing. Outside the tab's component, since the
// app unmounts tabs that were not used for a while; in memory only, since an `enum` can hold data.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import { isDraftChanged, type ValidationDraft } from './validationState';

const useDraftsStore = create<Readonly<Record<string, ValidationDraft | undefined>>>(() => ({}));

export function useValidationDraft(tabId: string): ValidationDraft | undefined {
  return useDraftsStore(byTab => byTab[tabId]);
}

export function validationDraft(tabId: string): ValidationDraft | undefined {
  return useDraftsStore.getState()[tabId];
}

export function setValidationDraft(tabId: string, draft: ValidationDraft): void {
  useDraftsStore.setState({ [tabId]: draft });
}

export function forgetValidationDraft(tabId: string): void {
  useDraftsStore.setState({ [tabId]: undefined });
}

export function hasUnsavedRules(tabId: string): boolean {
  const draft = validationDraft(tabId);
  return draft !== undefined && isDraftChanged(draft);
}

export const subscribeValidationDrafts = (listener: () => void): (() => void) =>
  useDraftsStore.subscribe(listener);
