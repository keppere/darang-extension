import type {
  EditorContext,
  KeyInput,
  Modifiers,
  ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';

/** Active pointer interaction returned by `ToolDefinition.onPointerDown`. */
export interface Gesture {
  move(event: ScenePointerEvent): void;
  modifiersChanged(modifiers: Modifiers): void;
  /** Commit at most one history entry for the completed gesture. */
  up(event: ScenePointerEvent): void;
  /** Escape, pointercancel or unmount: restore the pre-gesture state without committing. */
  cancel(): void;
}

/** Contract implemented once per canvas tool and registered in `toolRegistry`. */
export interface ToolDefinition {
  readonly id: string;
  readonly label: string;
  readonly shortcuts: readonly string[];
  /** Keep this tool active after committing (e.g. select, hand, eraser) without needing tool lock. */
  readonly sticky?: boolean;
  /** Whether the tool may operate when the board is in `'view'` mode (e.g. hand tool). */
  readonly allowInViewMode?: boolean;
  getCursor(event: ScenePointerEvent, ctx: EditorContext): string;
  onPointerMove?(event: ScenePointerEvent, ctx: EditorContext): void;
  onPointerDown(event: ScenePointerEvent, ctx: EditorContext): Gesture | null;
  onDoubleClick?(event: ScenePointerEvent, ctx: EditorContext): void;
  onKeyDown?(event: KeyInput, ctx: EditorContext): boolean;
  /** Called when modifier keys change between pointer gestures (e.g. during multi-point placement). */
  onModifiersChanged?(modifiers: Modifiers, ctx: EditorContext): void;
  onDeactivate?(ctx: EditorContext): void;
  /**
   * Abort any uncommitted multi-step tool state without committing (e.g. read-only, session swap, undo).
   * Returns true when there was something to abort.
   */
  onCancel?(ctx: EditorContext): boolean;
}
