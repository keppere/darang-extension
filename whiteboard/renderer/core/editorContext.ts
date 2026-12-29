import type {
  Arrowhead,
  BindingMode,
  ElementStyle,
  LinearPathType,
  TextAlign,
  TextFont,
  TextVerticalAlign,
  WhiteboardElement,
  WhiteboardScene
} from '@ext/whiteboard/shared/format';

export interface ExtraElementStyle {
  font: TextFont;
  fontSize: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  pathType?: LinearPathType;
  startHead: Arrowhead;
  endHead: Arrowhead;
}
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import type { MeasureEnv } from './drawOps';
import type { Bounds, Point } from './geometry';
import type { RotationFrame } from './rotation';

export interface Modifiers {
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
}

export const EMPTY_MODIFIERS: Modifiers = {
  shift: false,
  ctrl: false,
  meta: false,
  alt: false
};

/** Cross-platform Ctrl (Windows/Linux) or Cmd (macOS) primary shortcut modifier. */
export function isPrimaryModifier(modifiers: Modifiers): boolean {
  return modifiers.ctrl || modifiers.meta;
}

export type PointerButton = 'primary' | 'middle' | 'secondary';

export interface ScenePointerEvent {
  /** Pointer location in scene (world) coordinates. */
  point: Point;
  /** Pointer location in CSS pixels relative to the canvas top-left. */
  screenPoint: Point;
  button: PointerButton;
  pressure?: number;
  modifiers: Modifiers;
}

export interface KeyInput {
  key: string;
  code: string;
  modifiers: Modifiers;
  repeat: boolean;
}

export interface ViewportState {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

export type EditorMode = 'edit' | 'view';

export interface SnapGuide {
  axis: 'x' | 'y';
  position: number;
  start: number;
  end: number;
}

export interface BindingHighlight {
  elementId: string;
  point: Point;
  mode: BindingMode;
}

/**
 * Imperative editor host surface passed to tools and actions.
 * Decoupled from React, DOM APIs and Darang stores.
 */
export interface EditorContext {
  readonly mode: EditorMode;
  readonly allowNavigation: boolean;

  getScene(): WhiteboardScene;
  getElements(): readonly WhiteboardElement[];
  getElement(id: string): WhiteboardElement | undefined;
  getElementDefinition?(type: string): ElementDefinition | undefined;
  getSelection(): readonly string[];
  getSelectedElements(): readonly WhiteboardElement[];
  getEditingGroupId(): string | undefined;
  getEditingTextId(): string | undefined;

  getViewport(): ViewportState;
  setViewport(next: ViewportState): void;
  getCanvasSize(): CanvasSize;
  screenToScene(screenPoint: Point): Point;
  sceneToScreen(scenePoint: Point): Point;

  getActiveToolId(): string;
  setActiveTool(toolId: string): void;
  isToolLocked(): boolean;
  setToolLocked(locked: boolean): void;
  getCurrentStyle(): ElementStyle;
  setCurrentStyle(patch: Partial<ElementStyle>): void;
  getExtraStyle?(): ExtraElementStyle;
  getPreviewElements?(): readonly WhiteboardElement[];

  measureText: MeasureEnv['measureText'];

  setDraftElements(drafts: ReadonlyMap<string, WhiteboardElement> | undefined): void;
  setPreviewElements(elements: readonly WhiteboardElement[]): void;
  setMarquee(bounds: Bounds | undefined): void;
  setSnapGuides(guides: readonly SnapGuide[]): void;
  setHoveredElementId(id: string | undefined): void;
  setBindingHighlight(highlight: BindingHighlight | undefined): void;
  setPlacingLinear?(placing: boolean): void;
  getRotationFrame?(): RotationFrame | undefined;
  setRotationFrame?(frame: RotationFrame | undefined): void;
  setSelection(ids: readonly string[]): void;
  setEditingGroupId(groupId: string | undefined): void;

  /**
   * Apply a scene transformation as at most one undoable history entry.
   * The session runs `reconcile` inside the same entry. False when nothing changed or a limit refused the change.
   */
  commit(mutator: (scene: WhiteboardScene) => WhiteboardScene, description?: string): boolean;
  /** Tell the user why something was not done. */
  showNotice?(message: string): void;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;

  startTextEdit(elementId: string): void;
  finishTextEdit(commit?: boolean): void;
  nextId(): string;
  nextSeed(): number;

  copySelection?(): void;
  cutSelection?(): void;
  paste?(): void;
}
