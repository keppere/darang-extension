import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';

export const ACTION_SURFACES = ['toolbar', 'contextMenu', 'shortcut'] as const;
export type ActionSurface = (typeof ACTION_SURFACES)[number];

/** Contract implemented once per whiteboard command and registered in `actionRegistry`. */
export interface ActionDefinition {
  readonly id: string;
  readonly label: string;
  readonly shortcuts?: readonly string[];
  /** Shortcut badges displayed in menus when the browser handles keydown natively (e.g. copy/cut/paste). */
  readonly displayShortcuts?: readonly string[];
  readonly surfaces: readonly ActionSurface[];
  readonly allowInViewMode?: boolean;
  isEnabled(ctx: EditorContext): boolean;
  isChecked?(ctx: EditorContext): boolean;
  run(ctx: EditorContext): void;
}
