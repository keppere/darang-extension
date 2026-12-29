import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  DEFAULT_ELEMENT_STYLE,
  type ElementStyle,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import type {
  BindingHighlight,
  CanvasSize,
  SnapGuide
} from '@ext/whiteboard/renderer/core/editorContext';
import type { Bounds } from '@ext/whiteboard/renderer/core/geometry';
import type { RotationFrame } from '@ext/whiteboard/renderer/core/rotation';
import { INITIAL_EXTRA_STYLE_DEFAULTS, type ExtraStyleDefaults } from './styleDefaults';

export interface InteractionDataState {
  activeToolId: string;
  toolLocked: boolean;
  currentStyle: ElementStyle;
  extraStyle: ExtraStyleDefaults;
  clipboardFallbackText: string | undefined;
  selection: readonly string[];
  editingGroupId: string | undefined;
  editingTextId: string | undefined;
  draftElements: ReadonlyMap<string, WhiteboardElement> | undefined;
  previewElements: readonly WhiteboardElement[];
  marquee: Bounds | undefined;
  snapGuides: readonly SnapGuide[];
  hoveredElementId: string | undefined;
  bindingHighlight: BindingHighlight | undefined;
  rotationFrame: RotationFrame | undefined;
  isPlacingLinear: boolean;
  suppressNextDoubleClick: boolean;
  canvasSize: CanvasSize;
  cursor: string;
  spacePressed: boolean;
  isPanning: boolean;
  notice: string | undefined;
}

export interface InteractionStoreActions {
  setActiveToolId(toolId: string): void;
  setToolLocked(locked: boolean): void;
  patchCurrentStyle(patch: Partial<ElementStyle>): void;
  patchExtraStyle(patch: Partial<ExtraStyleDefaults>): void;
  setClipboardFallbackText(text: string | undefined): void;
  setSelection(ids: readonly string[]): void;
  setEditingGroupId(groupId: string | undefined): void;
  setEditingTextId(elementId: string | undefined): void;
  setDraftElements(drafts: ReadonlyMap<string, WhiteboardElement> | undefined): void;
  setPreviewElements(elements: readonly WhiteboardElement[]): void;
  setMarquee(bounds: Bounds | undefined): void;
  setSnapGuides(guides: readonly SnapGuide[]): void;
  setHoveredElementId(id: string | undefined): void;
  setBindingHighlight(highlight: BindingHighlight | undefined): void;
  setRotationFrame(frame: RotationFrame | undefined): void;
  setIsPlacingLinear(placing: boolean): void;
  setSuppressNextDoubleClick(suppress: boolean): void;
  setCanvasSize(size: CanvasSize): void;
  setCursor(cursor: string): void;
  setSpacePressed(pressed: boolean): void;
  setIsPanning(panning: boolean): void;
  setNotice(notice: string | undefined): void;
  resetTransient(): void;
}

export type InteractionStore = InteractionDataState & InteractionStoreActions;

export type InteractionStoreApi = StoreApi<InteractionStore>;

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Create an isolated per-board Zustand vanilla interaction store. */
export function createInteractionStore(
  initial: Partial<InteractionDataState> = {}
): InteractionStoreApi {
  return createStore<InteractionStore>((set, get) => ({
    activeToolId: initial.activeToolId ?? 'select',
    toolLocked: initial.toolLocked ?? false,
    currentStyle: initial.currentStyle ?? { ...DEFAULT_ELEMENT_STYLE },
    extraStyle: initial.extraStyle ?? { ...INITIAL_EXTRA_STYLE_DEFAULTS },
    clipboardFallbackText: initial.clipboardFallbackText,
    selection: initial.selection ?? [],
    editingGroupId: initial.editingGroupId,
    editingTextId: initial.editingTextId,
    draftElements: initial.draftElements,
    previewElements: initial.previewElements ?? [],
    marquee: initial.marquee,
    snapGuides: initial.snapGuides ?? [],
    hoveredElementId: initial.hoveredElementId,
    bindingHighlight: initial.bindingHighlight,
    rotationFrame: initial.rotationFrame,
    isPlacingLinear: initial.isPlacingLinear ?? false,
    suppressNextDoubleClick: initial.suppressNextDoubleClick ?? false,
    canvasSize: initial.canvasSize ?? { width: 0, height: 0 },
    cursor: initial.cursor ?? 'default',
    spacePressed: initial.spacePressed ?? false,
    isPanning: initial.isPanning ?? false,
    notice: initial.notice,

    setActiveToolId(toolId) {
      if (get().activeToolId !== toolId) {
        set({ activeToolId: toolId });
      }
    },
    setToolLocked(locked) {
      if (get().toolLocked !== locked) {
        set({ toolLocked: locked });
      }
    },
    patchCurrentStyle(patch) {
      set(state => ({ currentStyle: { ...state.currentStyle, ...patch } }));
    },
    patchExtraStyle(patch) {
      set(state => ({ extraStyle: { ...state.extraStyle, ...patch } }));
    },
    setClipboardFallbackText(text) {
      set({ clipboardFallbackText: text });
    },
    setSelection(ids) {
      if (!stringArraysEqual(get().selection, ids)) {
        set({ selection: [...ids] });
      }
    },
    setEditingGroupId(groupId) {
      if (get().editingGroupId !== groupId) {
        set({ editingGroupId: groupId });
      }
    },
    setEditingTextId(elementId) {
      if (get().editingTextId !== elementId) {
        set({ editingTextId: elementId });
      }
    },
    setDraftElements(drafts) {
      set({ draftElements: drafts });
    },
    setPreviewElements(elements) {
      set({ previewElements: elements });
    },
    setMarquee(bounds) {
      set({ marquee: bounds });
    },
    setSnapGuides(guides) {
      set({ snapGuides: guides });
    },
    setHoveredElementId(id) {
      if (get().hoveredElementId !== id) {
        set({ hoveredElementId: id });
      }
    },
    setBindingHighlight(highlight) {
      set({ bindingHighlight: highlight });
    },
    setRotationFrame(frame) {
      set({ rotationFrame: frame });
    },
    setIsPlacingLinear(placing) {
      if (get().isPlacingLinear !== placing) {
        set({ isPlacingLinear: placing });
      }
    },
    setSuppressNextDoubleClick(suppress) {
      if (get().suppressNextDoubleClick !== suppress) {
        set({ suppressNextDoubleClick: suppress });
      }
    },
    setCanvasSize(size) {
      const current = get().canvasSize;
      if (current.width !== size.width || current.height !== size.height) {
        set({ canvasSize: size });
      }
    },
    setCursor(cursor) {
      if (get().cursor !== cursor) {
        set({ cursor });
      }
    },
    setSpacePressed(pressed) {
      if (get().spacePressed !== pressed) {
        set({ spacePressed: pressed });
      }
    },
    setIsPanning(panning) {
      if (get().isPanning !== panning) {
        set({ isPanning: panning });
      }
    },
    setNotice(notice) {
      if (get().notice !== notice) {
        set({ notice });
      }
    },
    resetTransient() {
      set({
        draftElements: undefined,
        previewElements: [],
        marquee: undefined,
        snapGuides: [],
        hoveredElementId: undefined,
        bindingHighlight: undefined,
        rotationFrame: undefined,
        isPlacingLinear: false,
        suppressNextDoubleClick: false,
        editingTextId: undefined,
        spacePressed: false,
        isPanning: false
      });
    }
  }));
}
