import { useEffect, useEffectEvent } from 'react';

/**
 * Check whether the event target is inside a text input surface (input, textarea,
 * contenteditable, or Monaco editor) where native text editing owns undo/redo.
 */
export function isInteractiveTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') return true;
  if (
    target.getAttribute('contenteditable') === 'true' ||
    (target as HTMLElement).isContentEditable
  ) {
    return true;
  }
  if (target.closest('input, textarea, [contenteditable="true"], .monaco-editor')) {
    return true;
  }
  return false;
}

export interface UseDashboardShortcutsOptions {
  tabId: string;
  isActive: boolean;
  isDrawerOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

export function useDashboardShortcuts({
  isActive,
  isDrawerOpen,
  canUndo,
  canRedo,
  onUndo,
  onRedo
}: UseDashboardShortcutsOptions): void {
  const handleKeyDown = useEffectEvent((e: KeyboardEvent) => {
    // 1. Only on the active dashboard tab
    if (!isActive) return;

    // 2. Disabled while the widget drawer is open
    if (isDrawerOpen) return;

    // 3. Ignored in text inputs, contenteditable, or Monaco editor
    if (isInteractiveTextInput(e.target)) return;

    const isMod = e.ctrlKey || e.metaKey;
    if (!isMod || e.altKey) return;

    const isZ = e.key === 'z' || e.key === 'Z';
    const isY = e.key === 'y' || e.key === 'Y';

    // Undo: Mod+Z (without Shift)
    if (isZ && !e.shiftKey) {
      e.preventDefault();
      if (canUndo) {
        onUndo();
      }
      return;
    }

    // Redo: Mod+Shift+Z or Mod+Y
    if ((isZ && e.shiftKey) || (isY && !e.shiftKey)) {
      e.preventDefault();
      if (canRedo) {
        onRedo();
      }
      return;
    }
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => handleKeyDown(e);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
