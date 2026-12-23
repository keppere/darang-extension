// ──────────────────────────────────────────────
// notebook.store.ts — Manages v2 Notion-style notebook documents & dirty state
// ──────────────────────────────────────────────

import { create } from 'zustand';
import type { EditorState } from '@tiptap/pm/state';
import type { NotebookDocument, ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import type { NotebookTabHistory } from '@ext/notebook/renderer/notebookNavHistory';
import {
  canonicalNotebookHash,
  createEmptyNotebookV2
} from '@ext/notebook/shared/notebookDocument';

export interface NotebookStore {
  /** All open v2 notebook documents, keyed by their tab ID. */
  notebooks: Record<string, NotebookDocument>;
  /** Canonical content hash at the last save/load, used for dirty detection. */
  savedHashes: Record<string, string>;
  /**
   * Tabs whose document could not be read. Such a tab has no entry in `notebooks`,
   * so it can never be saved over the real file or cloud notebook.
   */
  loadErrors: Record<string, string>;
  /** Last autosave/flush error for an already-loaded notebook tab, shown inline with Retry. */
  saveErrors: Record<string, string>;
  /** In-memory ProseMirror EditorState stashed across hot-tab evictions (Undo/selection). */
  editorStates: Record<string, EditorState>;
  /** Ephemeral tab IDs whose title input should be focused & selected upon mount (new child pages). */
  pendingTitleFocusTabIds: Record<string, boolean>;
  /** Per-tab in-tab page navigation history (back/forward stack). */
  navHistory: Record<string, NotebookTabHistory>;
  /** Monotonic per-tab counter incremented on in-tab navigation to remount the editor canvas cleanly. */
  navEpochs: Record<string, number>;

  // ── Document lifecycle ──────────────────────────────────────
  createNotebook: (tabId: string, title?: string) => void;
  loadNotebook: (tabId: string, doc: NotebookDocument) => void;
  replaceNotebookFromRemote: (tabId: string, doc: NotebookDocument) => void;
  navigateToDocument: (
    tabId: string,
    doc: NotebookDocument,
    options: { history: NotebookTabHistory; focusTitle?: boolean; savedHash?: string }
  ) => void;
  navigateToLoadError: (tabId: string, message: string, history: NotebookTabHistory) => void;
  removeNotebook: (tabId: string) => void;
  setLoadError: (tabId: string, message: string) => void;
  clearLoadError: (tabId: string) => void;
  setSaveError: (tabId: string, message: string) => void;
  clearSaveError: (tabId: string) => void;
  requestTitleFocus: (tabId: string) => void;
  consumeTitleFocus: (tabId: string) => boolean;

  // ── Edits ───────────────────────────────────────────────────
  setNotebookTitle: (tabId: string, title: string) => void;
  syncNotebookTitle: (tabId: string, title: string, options?: { persisted?: boolean }) => void;
  setNotebookDoc: (tabId: string, doc: ProseMirrorDoc) => void;
  appendDoc: (tabId: string, appended: ProseMirrorDoc) => void;

  // ── Persistence & hot-tab state ─────────────────────────────
  markSaved: (tabId: string) => void;
  isDirty: (tabId: string) => boolean;
  getDocument: (tabId: string) => NotebookDocument | undefined;
  stashEditorState: (tabId: string, state: EditorState) => void;
  takeEditorState: (tabId: string) => EditorState | undefined;
  clearEditorState: (tabId: string) => void;
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function updateDoc(
  notebooks: Record<string, NotebookDocument>,
  tabId: string,
  updater: (doc: NotebookDocument) => NotebookDocument
): Record<string, NotebookDocument> {
  const doc = notebooks[tabId];
  if (!doc) return notebooks;
  return { ...notebooks, [tabId]: updater(doc) };
}

function rebaseSavedHashTitle(prevHash: string | undefined, nextTitle: string): string | undefined {
  if (!prevHash) return prevHash;
  try {
    const parsed = JSON.parse(prevHash) as { doc?: ProseMirrorDoc };
    if (parsed && parsed.doc && typeof parsed.doc === 'object') {
      return canonicalNotebookHash({ version: 2, title: nextTitle, doc: parsed.doc });
    }
  } catch {
    // Non-JSON savedHash (if ever seeded artificially) stays untouched.
  }
  return prevHash;
}

function applyLoadedDocState(
  s: NotebookStore,
  tabId: string,
  doc: NotebookDocument,
  savedHash = canonicalNotebookHash(doc)
) {
  return {
    notebooks: { ...s.notebooks, [tabId]: doc },
    savedHashes: { ...s.savedHashes, [tabId]: savedHash },
    loadErrors: withoutKey(s.loadErrors, tabId),
    saveErrors: withoutKey(s.saveErrors, tabId),
    editorStates: withoutKey(s.editorStates, tabId)
  };
}

function applyNavigationTargetState(
  s: NotebookStore,
  tabId: string,
  history: NotebookTabHistory,
  focusTitle?: boolean
) {
  return {
    navHistory: { ...s.navHistory, [tabId]: history },
    navEpochs: { ...s.navEpochs, [tabId]: (s.navEpochs[tabId] ?? 0) + 1 },
    pendingTitleFocusTabIds: focusTitle
      ? { ...s.pendingTitleFocusTabIds, [tabId]: true }
      : withoutKey(s.pendingTitleFocusTabIds, tabId)
  };
}

export const useNotebookStore = create<NotebookStore>((set, get) => ({
  notebooks: {},
  savedHashes: {},
  loadErrors: {},
  saveErrors: {},
  editorStates: {},
  pendingTitleFocusTabIds: {},
  navHistory: {},
  navEpochs: {},

  createNotebook: (tabId, title) => {
    const doc = createEmptyNotebookV2(title);
    set(s => applyLoadedDocState(s, tabId, doc, ''));
  },

  loadNotebook: (tabId, doc) => {
    set(s => applyLoadedDocState(s, tabId, doc));
  },

  replaceNotebookFromRemote: (tabId, doc) => {
    set(s => applyLoadedDocState(s, tabId, doc));
  },

  navigateToDocument: (tabId, doc, options) => {
    set(s => ({
      ...applyLoadedDocState(s, tabId, doc, options.savedHash),
      ...applyNavigationTargetState(s, tabId, options.history, options.focusTitle)
    }));
  },

  navigateToLoadError: (tabId, message, history) => {
    set(s => ({
      notebooks: withoutKey(s.notebooks, tabId),
      savedHashes: withoutKey(s.savedHashes, tabId),
      loadErrors: { ...s.loadErrors, [tabId]: message },
      saveErrors: withoutKey(s.saveErrors, tabId),
      editorStates: withoutKey(s.editorStates, tabId),
      ...applyNavigationTargetState(s, tabId, history, false)
    }));
  },

  removeNotebook: tabId => {
    set(s => ({
      notebooks: withoutKey(s.notebooks, tabId),
      savedHashes: withoutKey(s.savedHashes, tabId),
      loadErrors: withoutKey(s.loadErrors, tabId),
      saveErrors: withoutKey(s.saveErrors, tabId),
      editorStates: withoutKey(s.editorStates, tabId),
      pendingTitleFocusTabIds: withoutKey(s.pendingTitleFocusTabIds, tabId),
      navHistory: withoutKey(s.navHistory, tabId),
      navEpochs: withoutKey(s.navEpochs, tabId)
    }));
  },

  setLoadError: (tabId, message) => {
    if (get().loadErrors[tabId] === message && !get().notebooks[tabId]) return;
    set(s => ({
      notebooks: withoutKey(s.notebooks, tabId),
      savedHashes: withoutKey(s.savedHashes, tabId),
      loadErrors: { ...s.loadErrors, [tabId]: message },
      saveErrors: withoutKey(s.saveErrors, tabId),
      editorStates: withoutKey(s.editorStates, tabId)
    }));
  },

  clearLoadError: tabId => {
    set(s => ({ loadErrors: withoutKey(s.loadErrors, tabId) }));
  },

  setSaveError: (tabId, message) => {
    if (get().saveErrors[tabId] === message) return;
    set(s => ({ saveErrors: { ...s.saveErrors, [tabId]: message } }));
  },

  clearSaveError: tabId => {
    set(s => ({ saveErrors: withoutKey(s.saveErrors, tabId) }));
  },

  requestTitleFocus: tabId => {
    set(s => ({
      pendingTitleFocusTabIds: { ...s.pendingTitleFocusTabIds, [tabId]: true }
    }));
  },

  consumeTitleFocus: tabId => {
    if (!get().pendingTitleFocusTabIds[tabId]) return false;
    set(s => ({
      pendingTitleFocusTabIds: withoutKey(s.pendingTitleFocusTabIds, tabId)
    }));
    return true;
  },

  setNotebookTitle: (tabId, title) => {
    set(s => ({
      notebooks: updateDoc(s.notebooks, tabId, doc => ({
        ...doc,
        title,
        updatedAt: new Date().toISOString()
      }))
    }));
  },

  syncNotebookTitle: (tabId, title, options) => {
    set(s => {
      const current = s.notebooks[tabId];
      if (!current) return s;
      const persisted = options?.persisted === true;
      const nextSavedHash = persisted
        ? rebaseSavedHashTitle(s.savedHashes[tabId], title)
        : s.savedHashes[tabId];
      const nextNotebooks =
        current.title === title
          ? s.notebooks
          : {
              ...s.notebooks,
              [tabId]: {
                ...current,
                title,
                updatedAt: persisted ? current.updatedAt : new Date().toISOString()
              }
            };
      const nextSavedHashes =
        nextSavedHash !== undefined && nextSavedHash !== s.savedHashes[tabId]
          ? { ...s.savedHashes, [tabId]: nextSavedHash }
          : s.savedHashes;
      return {
        notebooks: nextNotebooks,
        savedHashes: nextSavedHashes
      };
    });
  },

  setNotebookDoc: (tabId, nextDoc) => {
    set(s => ({
      notebooks: updateDoc(s.notebooks, tabId, doc => ({
        ...doc,
        doc: nextDoc,
        updatedAt: new Date().toISOString()
      }))
    }));
  },

  appendDoc: (tabId, appended) => {
    if (!appended.content || appended.content.length === 0) return;
    set(s => ({
      notebooks: updateDoc(s.notebooks, tabId, doc => {
        const currentIsSingleEmptyParagraph =
          doc.doc.content.length === 1 &&
          doc.doc.content[0].type === 'paragraph' &&
          !doc.doc.content[0].attrs?.blockTextColor &&
          !doc.doc.content[0].attrs?.blockBackground &&
          (!doc.doc.content[0].content || doc.doc.content[0].content.length === 0);
        const baseContent = currentIsSingleEmptyParagraph ? [] : doc.doc.content;
        return {
          ...doc,
          doc: {
            type: 'doc',
            content: [...baseContent, ...appended.content]
          },
          updatedAt: new Date().toISOString()
        };
      })
    }));
  },

  markSaved: tabId => {
    const doc = get().notebooks[tabId];
    if (!doc) return;
    const hash = canonicalNotebookHash(doc);
    set(s => ({
      savedHashes: { ...s.savedHashes, [tabId]: hash },
      saveErrors: withoutKey(s.saveErrors, tabId)
    }));
  },

  isDirty: tabId => {
    const { notebooks, savedHashes } = get();
    const doc = notebooks[tabId];
    if (!doc) return false;
    return canonicalNotebookHash(doc) !== (savedHashes[tabId] ?? '');
  },

  getDocument: tabId => get().notebooks[tabId],

  stashEditorState: (tabId, state) => {
    set(s => ({ editorStates: { ...s.editorStates, [tabId]: state } }));
  },

  takeEditorState: tabId => {
    const existing = get().editorStates[tabId];
    if (!existing) return undefined;
    set(s => ({ editorStates: withoutKey(s.editorStates, tabId) }));
    return existing;
  },

  clearEditorState: tabId => {
    set(s => ({ editorStates: withoutKey(s.editorStates, tabId) }));
  }
}));
