// ──────────────────────────────────────────────
// stagedEdits.store.ts: what each open Documents tab has staged, and the text typed in its drawer that is not staged yet.
// Outside the tab's component, since the app unmounts tabs that were not used for a while; in memory only, since a
// document can hold personal data.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import {
  NO_STAGED_EDITS,
  stagedDocument,
  stagedReducer,
  type StagedAction,
  type StagedState
} from '@ext/dialect-mongodb/shared/stagedEdits';

const useStagedEditsStore = create<Readonly<Record<string, StagedState | undefined>>>(() => ({}));

/** A document written as text and not applied. A tab has one at most: that of the document open in its drawer. */
export interface TypedText {
  /** `rowKey` of the document. */
  readonly key: string;
  readonly text: string;
}

/** A store of its own: each key pressed would otherwise build the rows of the page again. */
const useTypedTextStore = create<Readonly<Record<string, TypedText | undefined>>>(() => ({}));

export function useTypedText(tabId: string, key: string): string | undefined {
  return useTypedTextStore(byTab => (byTab[tabId]?.key === key ? byTab[tabId].text : undefined));
}

export function typedText(tabId: string): TypedText | undefined {
  return useTypedTextStore.getState()[tabId];
}

export function setTypedText(tabId: string, typed: TypedText | undefined): void {
  useTypedTextStore.setState({ [tabId]: typed });
}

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
  if (after === before) return;
  useStagedEditsStore.setState({ [tabId]: after });
  const typed = typedText(tabId);
  // A new document is only here: once it is taken away, its text has no document.
  const isGone =
    typed &&
    stagedDocument(before, typed.key)?.origin.kind === 'new' &&
    !stagedDocument(after, typed.key);
  if (isGone) setTypedText(tabId, undefined);
}

export function forgetStagedEdits(tabId: string): void {
  useStagedEditsStore.setState({ [tabId]: undefined });
  setTypedText(tabId, undefined);
}

/** Documents with changes that closing the tab would throw away. */
export function countUnsavedDocuments(tabId: string): number {
  const staged = stagedEdits(tabId);
  const typed = typedText(tabId);
  const isOneMore = typed !== undefined && !stagedDocument(staged, typed.key);
  return staged.documents.length + (isOneMore ? 1 : 0);
}

export function subscribeUnsavedDocuments(listener: () => void): () => void {
  const stops = [useStagedEditsStore.subscribe(listener), useTypedTextStore.subscribe(listener)];
  return () => stops.forEach(stop => stop());
}
