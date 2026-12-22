import { yieldToEventLoop } from '@shared/utils/async';
import { isDomTextInputFocused } from '@host/renderer/platform';

export { isDomTextInputFocused };

/**
 * Optional interaction-probe surface that `<Whiteboard>` / `WhiteboardSession` may attach
 * in future controls/text-editing milestones. When absent, DOM focus and active-pointer tracking
 * provide conservative detection for gesture/text-edit guards and `Ctrl/Cmd+S` text commit.
 */
export interface WhiteboardEditorHooks {
  isGestureActive?: () => boolean;
  isEditingText?: () => boolean;
  commitTextEdit?: () => boolean | Promise<boolean | void>;
  getContainer?: () => HTMLElement | null;
}

export interface WhiteboardInteractionActivity {
  isGestureActive: boolean;
  isEditingText: boolean;
}

const hooksByTabId = new Map<string, WhiteboardEditorHooks>();
const activePointerTabs = new Set<string>();
const interactionActivityByTabId = new Map<string, WhiteboardInteractionActivity>();

export function registerWhiteboardEditorHooks(
  tabId: string,
  hooks: WhiteboardEditorHooks
): () => void {
  hooksByTabId.set(tabId, hooks);
  return () => {
    if (hooksByTabId.get(tabId) === hooks) {
      hooksByTabId.delete(tabId);
    }
    activePointerTabs.delete(tabId);
    interactionActivityByTabId.delete(tabId);
  };
}

export function setWhiteboardInteractionActivity(
  tabId: string,
  activity: WhiteboardInteractionActivity
): void {
  const prev = interactionActivityByTabId.get(tabId);
  const wasActive = Boolean(prev?.isGestureActive || prev?.isEditingText);
  const nowActive = activity.isGestureActive || activity.isEditingText;
  interactionActivityByTabId.set(tabId, activity);
  if (!activity.isGestureActive) {
    activePointerTabs.delete(tabId);
  }
  if (wasActive && !nowActive) {
    window.dispatchEvent(new CustomEvent('whiteboard:interaction-ended', { detail: { tabId } }));
  }
}

export function setWhiteboardPointerGestureActive(tabId: string, active: boolean): void {
  const wasActive = activePointerTabs.has(tabId);
  if (active) {
    activePointerTabs.add(tabId);
  } else {
    activePointerTabs.delete(tabId);
    if (wasActive) {
      window.dispatchEvent(new CustomEvent('whiteboard:interaction-ended', { detail: { tabId } }));
    }
  }
}

export function isWhiteboardCanvasFocused(
  activeEl: Element | null = document.activeElement
): boolean {
  if (!(activeEl instanceof HTMLElement)) return false;
  return Boolean(activeEl.closest('[data-testid="whiteboard"]'));
}

export function getWhiteboardCanvasAreaSize(
  tabId: string
): { width: number; height: number } | undefined {
  const container = hooksByTabId.get(tabId)?.getContainer?.();
  const canvasArea = container?.querySelector<HTMLElement>(
    '[data-testid="whiteboard-canvas-area"]'
  );
  if (!canvasArea) return undefined;
  const rect = canvasArea.getBoundingClientRect();
  const width = rect.width > 0 ? rect.width : canvasArea.clientWidth;
  const height = rect.height > 0 ? rect.height : canvasArea.clientHeight;
  return width > 0 && height > 0 ? { width, height } : undefined;
}

export function isWhiteboardGestureActive(tabId: string): boolean {
  const hooks = hooksByTabId.get(tabId);
  if (hooks?.isGestureActive?.()) return true;
  if (interactionActivityByTabId.get(tabId)?.isGestureActive) return true;
  return activePointerTabs.has(tabId);
}

export function isWhiteboardTextEditing(tabId: string): boolean {
  const hooks = hooksByTabId.get(tabId);
  if (hooks?.isEditingText?.()) return true;
  if (interactionActivityByTabId.get(tabId)?.isEditingText) return true;
  const container = hooks?.getContainer?.();
  if (!container) return false;
  if (container.querySelector('[data-testid="whiteboard-text-editor"]')) return true;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return (
    container.contains(active) &&
    (active instanceof HTMLTextAreaElement ||
      active instanceof HTMLInputElement ||
      active.isContentEditable ||
      Boolean(active.closest('[data-whiteboard-text-editor]')))
  );
}

/** Commits any open in-canvas text editor before an explicit save (`Ctrl/Cmd+S` or close flush). */
export async function commitActiveWhiteboardTextEdit(tabId: string): Promise<void> {
  const hooks = hooksByTabId.get(tabId);
  if (hooks?.commitTextEdit) {
    await hooks.commitTextEdit();
    await yieldToEventLoop();
    return;
  }

  const container = hooks?.getContainer?.();
  const overlayEditor = container?.querySelector<HTMLElement>(
    '[data-testid="whiteboard-text-editor"]'
  );
  if (overlayEditor) {
    overlayEditor.dispatchEvent(new CustomEvent('whiteboard:commit-text-edit', { bubbles: false }));
    overlayEditor.blur();
  }

  window.dispatchEvent(new CustomEvent('whiteboard:commit-text-edit', { detail: { tabId } }));
  const active = document.activeElement;
  if (
    container &&
    active instanceof HTMLElement &&
    active !== overlayEditor &&
    container.contains(active) &&
    isDomTextInputFocused(active)
  ) {
    active.blur();
  }
  await yieldToEventLoop();
}
