import {
  DEFAULT_ELEMENT_STYLE,
  createEmptyScene,
  type ElementStyle,
  type WhiteboardElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type { MeasureEnv, TextMeasureInput } from './drawOps';
import {
  EMPTY_MODIFIERS,
  type BindingHighlight,
  type CanvasSize,
  type EditorContext,
  type EditorMode,
  type KeyInput,
  type Modifiers,
  type PointerButton,
  type ScenePointerEvent,
  type SnapGuide,
  type ViewportState
} from './editorContext';
import type { Bounds, Point } from './geometry';
import type { RotationFrame } from './rotation';

export interface MockMeasureEnvOptions {
  /** Approximate character width multiplier relative to `fontSize`. Defaults to `0.6`. */
  charWidthFactor?: number;
}

/** Deterministic, DOM-free `MeasureEnv` for unit and contract tests. */
export function createMockMeasureEnv(options: MockMeasureEnvOptions = {}): MeasureEnv {
  const charWidthFactor = options.charWidthFactor ?? 0.6;

  return {
    measureText(input: TextMeasureInput) {
      const charWidth = input.fontSize * charWidthFactor;
      const rawLines = input.text.split('\n');
      const lines: Array<{ text: string; width: number }> = [];

      for (const rawLine of rawLines) {
        if (input.maxWidth === undefined || input.maxWidth <= 0) {
          lines.push({ text: rawLine, width: rawLine.length * charWidth });
          continue;
        }
        const maxChars = Math.max(1, Math.floor(input.maxWidth / charWidth));
        if (rawLine.length === 0) {
          lines.push({ text: '', width: 0 });
          continue;
        }
        for (let i = 0; i < rawLine.length; i += maxChars) {
          const slice = rawLine.slice(i, i + maxChars);
          lines.push({ text: slice, width: slice.length * charWidth });
        }
      }

      const maxLineWidth = lines.reduce((max, line) => Math.max(max, line.width), 0);
      const linePx = input.fontSize * input.lineHeight;
      return {
        width: maxLineWidth,
        height: lines.length * linePx,
        lines
      };
    }
  };
}

export interface MockEditorContextOptions {
  mode?: EditorMode;
  allowNavigation?: boolean;
  scene?: WhiteboardScene;
  selection?: readonly string[];
  activeToolId?: string;
  toolLocked?: boolean;
  viewport?: ViewportState;
  canvasSize?: CanvasSize;
  style?: Partial<ElementStyle>;
  measureEnv?: MeasureEnv;
}

export interface MockEditorContext extends EditorContext {
  getCommitCount(): number;
  getUndoCount(): number;
  getRedoCount(): number;
  getDraftElements(): ReadonlyMap<string, WhiteboardElement> | undefined;
  getPreviewElements(): readonly WhiteboardElement[];
  getMarquee(): Bounds | undefined;
  getSnapGuides(): readonly SnapGuide[];
  getHoveredElementId(): string | undefined;
  getBindingHighlight(): BindingHighlight | undefined;
  getRotationFrame(): RotationFrame | undefined;
  isPlacingLinear(): boolean;
}

/** Stateful, DOM-free `EditorContext` implementation for tool and action tests. */
export function createMockEditorContext(options: MockEditorContextOptions = {}): MockEditorContext {
  let scene: WhiteboardScene = options.scene ?? createEmptyScene();
  const undoStack: WhiteboardScene[] = [];
  const redoStack: WhiteboardScene[] = [];
  let selection: string[] = [...(options.selection ?? [])];
  let editingGroupId: string | undefined;
  let editingTextId: string | undefined;
  let activeToolId = options.activeToolId ?? 'select';
  let toolLocked = options.toolLocked ?? false;
  let viewport: ViewportState = options.viewport ?? { scrollX: 0, scrollY: 0, zoom: 1 };
  const canvasSize: CanvasSize = options.canvasSize ?? { width: 1200, height: 800 };
  let currentStyle: ElementStyle = { ...DEFAULT_ELEMENT_STYLE, ...options.style };
  const measureEnv = options.measureEnv ?? createMockMeasureEnv();

  let draftElements: ReadonlyMap<string, WhiteboardElement> | undefined;
  let previewElements: readonly WhiteboardElement[] = [];
  let marquee: Bounds | undefined;
  let snapGuides: readonly SnapGuide[] = [];
  let hoveredElementId: string | undefined;
  let bindingHighlight: BindingHighlight | undefined;
  let rotationFrame: RotationFrame | undefined;
  let placingLinear = false;

  let commitCount = 0;
  let undoCount = 0;
  let redoCount = 0;
  let idSeq = 1;
  let seedSeq = 100;

  return {
    mode: options.mode ?? 'edit',
    allowNavigation: options.allowNavigation ?? true,

    getScene: () => scene,
    getElements: () => scene.elements,
    getElement: id => scene.elements.find(el => el.id === id),
    getSelection: () => selection,
    getSelectedElements: () => {
      const selectedSet = new Set(selection);
      return scene.elements.filter(el => selectedSet.has(el.id));
    },
    getEditingGroupId: () => editingGroupId,
    getEditingTextId: () => editingTextId,

    getViewport: () => viewport,
    setViewport: next => {
      viewport = next;
    },
    getCanvasSize: () => canvasSize,
    screenToScene: screenPoint => ({
      x: screenPoint.x / viewport.zoom - viewport.scrollX,
      y: screenPoint.y / viewport.zoom - viewport.scrollY
    }),
    sceneToScreen: scenePoint => ({
      x: (scenePoint.x + viewport.scrollX) * viewport.zoom,
      y: (scenePoint.y + viewport.scrollY) * viewport.zoom
    }),

    getActiveToolId: () => activeToolId,
    setActiveTool: toolId => {
      activeToolId = toolId;
    },
    isToolLocked: () => toolLocked,
    setToolLocked: locked => {
      toolLocked = locked;
    },
    getCurrentStyle: () => currentStyle,
    setCurrentStyle: patch => {
      currentStyle = { ...currentStyle, ...patch };
    },

    measureText: input => measureEnv.measureText(input),

    setDraftElements: drafts => {
      draftElements = drafts;
    },
    setPreviewElements: elements => {
      previewElements = elements;
    },
    setMarquee: nextMarquee => {
      marquee = nextMarquee;
    },
    setSnapGuides: guides => {
      snapGuides = guides;
    },
    setHoveredElementId: id => {
      hoveredElementId = id;
    },
    setBindingHighlight: highlight => {
      bindingHighlight = highlight;
    },
    setPlacingLinear: placing => {
      placingLinear = placing;
    },
    getRotationFrame: () => rotationFrame,
    setRotationFrame: frame => {
      rotationFrame = frame;
    },
    setSelection: ids => {
      selection = [...ids];
    },
    setEditingGroupId: groupId => {
      editingGroupId = groupId;
    },

    commit: mutator => {
      undoStack.push(scene);
      redoStack.length = 0;
      scene = mutator(scene);
      commitCount += 1;
      return true;
    },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    undo: () => {
      const prev = undoStack.pop();
      if (!prev) return;
      redoStack.push(scene);
      scene = prev;
      undoCount += 1;
    },
    redo: () => {
      const next = redoStack.pop();
      if (!next) return;
      undoStack.push(scene);
      scene = next;
      redoCount += 1;
    },

    startTextEdit: elementId => {
      editingTextId = elementId;
    },
    finishTextEdit: () => {
      editingTextId = undefined;
    },
    nextId: () => `wb-id-${idSeq++}`,
    nextSeed: () => seedSeq++,

    getCommitCount: () => commitCount,
    getUndoCount: () => undoCount,
    getRedoCount: () => redoCount,
    getDraftElements: () => draftElements,
    getPreviewElements: () => previewElements,
    getMarquee: () => marquee,
    getSnapGuides: () => snapGuides,
    getHoveredElementId: () => hoveredElementId,
    getBindingHighlight: () => bindingHighlight,
    isPlacingLinear: () => placingLinear
  };
}

export interface ScenePointerEventOptions {
  point?: Point;
  screenPoint?: Point;
  button?: PointerButton;
  pressure?: number;
  modifiers?: Partial<Modifiers>;
}

export function createScenePointerEvent(options: ScenePointerEventOptions = {}): ScenePointerEvent {
  const point = options.point ?? { x: 100, y: 100 };
  return {
    point,
    screenPoint: options.screenPoint ?? point,
    button: options.button ?? 'primary',
    ...(options.pressure !== undefined ? { pressure: options.pressure } : {}),
    modifiers: { ...EMPTY_MODIFIERS, ...options.modifiers }
  };
}

export interface KeyInputOptions {
  key?: string;
  code?: string;
  modifiers?: Partial<Modifiers>;
  repeat?: boolean;
}

export function createKeyInput(options: KeyInputOptions = {}): KeyInput {
  const key = options.key ?? 'a';
  return {
    key,
    code: options.code ?? `Key${key.toUpperCase()}`,
    modifiers: { ...EMPTY_MODIFIERS, ...options.modifiers },
    repeat: options.repeat ?? false
  };
}
