import { create } from 'zustand';
import { WHITEBOARD_MAX_PUSH_BYTES, WHITEBOARD_WARN_BYTES } from '@ext/whiteboard/shared/limits';

export interface WhiteboardEntryState {
  tabId: string;
  cloudDocumentId?: string;
  dirty: boolean;
  dirtyRevision: number;
  savedContent?: string;
  updatedAt?: string;
  byteLength: number;
  readOnly: boolean;
  readOnlyVersion?: number;
  loadError?: string;
  saveError?: string;
  saving: boolean;
  loaded: boolean;
  warnOversize: boolean;
  syncBlocked: boolean;
}

interface WhiteboardStore {
  entries: Record<string, WhiteboardEntryState>;
  markLoaded: (
    tabId: string,
    info: {
      cloudDocumentId?: string;
      savedContent?: string;
      updatedAt?: string;
      byteLength: number;
      readOnly: boolean;
      readOnlyVersion?: number;
    }
  ) => void;
  setLoadError: (tabId: string, error: string | undefined) => void;
  setDirtyState: (
    tabId: string,
    info: { dirty: boolean; dirtyRevision: number; byteLength: number }
  ) => void;
  setSaving: (tabId: string, saving: boolean) => void;
  setSaveError: (tabId: string, error: string | undefined) => void;
  markSaved: (
    tabId: string,
    info: {
      cloudDocumentId?: string;
      savedContent: string;
      updatedAt?: string;
      byteLength: number;
    }
  ) => void;
  setCloudDocumentId: (tabId: string, cloudDocumentId: string) => void;
  removeWhiteboard: (tabId: string) => void;
}

function sizeFlags(byteLength: number) {
  return {
    warnOversize: byteLength >= WHITEBOARD_WARN_BYTES,
    syncBlocked: byteLength > WHITEBOARD_MAX_PUSH_BYTES
  };
}

export const useWhiteboardStore = create<WhiteboardStore>(set => ({
  entries: {},

  markLoaded: (tabId, info) =>
    set(s => ({
      entries: {
        ...s.entries,
        [tabId]: {
          tabId,
          cloudDocumentId: info.cloudDocumentId ?? s.entries[tabId]?.cloudDocumentId,
          dirty: false,
          dirtyRevision: s.entries[tabId]?.dirtyRevision ?? 0,
          savedContent: info.savedContent,
          updatedAt: info.updatedAt,
          byteLength: info.byteLength,
          readOnly: info.readOnly,
          readOnlyVersion: info.readOnlyVersion,
          loadError: undefined,
          saveError: undefined,
          saving: false,
          loaded: true,
          ...sizeFlags(info.byteLength)
        }
      }
    })),

  setLoadError: (tabId, error) =>
    set(s => {
      const existing = s.entries[tabId];
      return {
        entries: {
          ...s.entries,
          [tabId]: {
            ...(existing ?? {
              tabId,
              dirty: false,
              dirtyRevision: 0,
              byteLength: 0,
              readOnly: false,
              saving: false,
              loaded: false,
              warnOversize: false,
              syncBlocked: false
            }),
            loadError: error,
            saving: false
          }
        }
      };
    }),

  setDirtyState: (tabId, info) =>
    set(s => {
      const existing = s.entries[tabId];
      if (!existing) return s;
      return {
        entries: {
          ...s.entries,
          [tabId]: {
            ...existing,
            dirty: info.dirty,
            dirtyRevision: info.dirtyRevision,
            byteLength: info.byteLength,
            ...sizeFlags(info.byteLength)
          }
        }
      };
    }),

  setSaving: (tabId, saving) =>
    set(s => {
      const existing = s.entries[tabId];
      if (!existing) return s;
      return {
        entries: {
          ...s.entries,
          [tabId]: { ...existing, saving }
        }
      };
    }),

  setSaveError: (tabId, error) =>
    set(s => {
      const existing = s.entries[tabId];
      if (!existing) return s;
      return {
        entries: {
          ...s.entries,
          [tabId]: { ...existing, saveError: error, saving: false }
        }
      };
    }),

  markSaved: (tabId, info) =>
    set(s => {
      const existing = s.entries[tabId];
      return {
        entries: {
          ...s.entries,
          [tabId]: {
            ...(existing ?? {
              tabId,
              dirtyRevision: 0,
              readOnly: false,
              loaded: true
            }),
            cloudDocumentId: info.cloudDocumentId ?? existing?.cloudDocumentId,
            dirty: false,
            savedContent: info.savedContent,
            updatedAt: info.updatedAt ?? existing?.updatedAt,
            byteLength: info.byteLength,
            saveError: undefined,
            loadError: undefined,
            saving: false,
            ...sizeFlags(info.byteLength)
          }
        }
      };
    }),

  setCloudDocumentId: (tabId, cloudDocumentId) =>
    set(s => {
      const existing = s.entries[tabId];
      if (!existing) return s;
      return {
        entries: {
          ...s.entries,
          [tabId]: { ...existing, cloudDocumentId }
        }
      };
    }),

  removeWhiteboard: tabId =>
    set(s => {
      if (!(tabId in s.entries)) return s;
      const next = { ...s.entries };
      delete next[tabId];
      return { entries: next };
    })
}));
