import { create } from 'zustand';
import type { Draft } from './editing';

/**
 * The unsaved edits of each Kubernetes object page, by tab. They live here and not in the page's state because a tab that goes cold
 * (only a few tabs stay mounted) unmounts its page: its edits must be there when it comes back, and closing the tab has to ask
 * before it throws them away (`guardUnsavedRowChanges`). A page removes its entry when its tab is closed.
 *
 * Only the type of a draft comes from `./editing`: this store is in the entry chunk, and the editing code (the YAML
 * library) is not.
 */
interface KubeEditDraftState {
  drafts: Record<string, Draft>;
  /**
   * What was typed in a tab's YAML view, so that coming back to it restores the text exactly (comments, spacing, a half-typed document).
   * `error` is set while the text is not a valid manifest: the draft is then still the last valid one, and the text is what is unsaved.
   */
  yaml: Record<string, { text: string; error?: string }>;
  /** Change a tab's draft; a draft with nothing left in it is dropped. */
  update: (tabId: string, change: (draft: Draft) => Draft) => void;
  setYaml: (tabId: string, typed: { text: string; error?: string } | null) => void;
  /** Throw away a tab's draft and its typed YAML. */
  clear: (tabId: string) => void;
}

const EMPTY: Draft = { entries: new Map() };

export const useKubeEditDraftStore = create<KubeEditDraftState>(set => ({
  drafts: {},
  yaml: {},
  update: (tabId, change) =>
    set(s => {
      const current = s.drafts[tabId] ?? EMPTY;
      const next = change(current);
      if (next === current) return s;
      const drafts = { ...s.drafts };
      if (next.entries.size > 0) drafts[tabId] = next;
      else delete drafts[tabId];
      return { drafts };
    }),
  setYaml: (tabId, typed) =>
    set(s => {
      if (!typed && !(tabId in s.yaml)) return s;
      const yaml = { ...s.yaml };
      if (typed) yaml[tabId] = typed;
      else delete yaml[tabId];
      return { yaml };
    }),
  clear: tabId =>
    set(s => {
      if (!(tabId in s.drafts) && !(tabId in s.yaml)) return s;
      const drafts = { ...s.drafts };
      const yaml = { ...s.yaml };
      delete drafts[tabId];
      delete yaml[tabId];
      return { drafts, yaml };
    })
}));

/** The unsaved edits of one tab's object page (YAML that does not parse counts as one: it is text the person typed). */
export const unsavedKubeEdits = (tabId: string): number => {
  const state = useKubeEditDraftStore.getState();
  return state.drafts[tabId]?.entries.size || (state.yaml[tabId]?.error ? 1 : 0);
};
