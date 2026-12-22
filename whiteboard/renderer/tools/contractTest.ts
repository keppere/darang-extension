import { describe, expect, it } from 'vitest';
import { areWhiteboardScenesEquivalent } from '@ext/whiteboard/shared/equivalence';
import {
  EMPTY_MODIFIERS,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import {
  createKeyInput,
  createMockEditorContext,
  createScenePointerEvent,
  type MockEditorContext
} from '@ext/whiteboard/renderer/core/testContext';
import type { ToolDefinition } from './types';

export interface ToolContractOptions {
  setupContext?: (ctx: MockEditorContext) => void;
  pointerDownEvent?: ScenePointerEvent;
  moveEvent?: ScenePointerEvent;
  upEvent?: ScenePointerEvent;
  expectGestureOnPointerDown?: boolean;
}

/**
 * Reusable Vitest suite verifying that a `ToolDefinition` fulfils the extension contract:
 * valid metadata, cursor reporting, gesture cancel leaving scene untouched, commit committing
 * at most one history entry, and optional hooks behaving cleanly.
 */
export function describeToolContract(
  tool: ToolDefinition,
  options: ToolContractOptions = {}
): void {
  const makeContext = (mode: 'edit' | 'view' = 'edit'): MockEditorContext => {
    const ctx = createMockEditorContext({ mode, activeToolId: tool.id });
    options.setupContext?.(ctx);
    return ctx;
  };

  describe(`ToolDefinition contract: ${tool.id}`, () => {
    it('declares valid id, label and shortcuts', () => {
      expect(typeof tool.id).toBe('string');
      expect(tool.id.length).toBeGreaterThan(0);
      expect(typeof tool.label).toBe('string');
      expect(tool.label.length).toBeGreaterThan(0);
      expect(Array.isArray(tool.shortcuts)).toBe(true);
      for (const shortcut of tool.shortcuts) {
        expect(typeof shortcut).toBe('string');
        expect(shortcut.length).toBeGreaterThan(0);
      }
    });

    it('returns a non-empty cursor in edit and view modes', () => {
      const down = options.pointerDownEvent ?? createScenePointerEvent();
      const editCursor = tool.getCursor(down, makeContext('edit'));
      const viewCursor = tool.getCursor(down, makeContext('view'));
      expect(typeof editCursor).toBe('string');
      expect(editCursor.length).toBeGreaterThan(0);
      expect(typeof viewCursor).toBe('string');
      expect(viewCursor.length).toBeGreaterThan(0);
    });

    it('runs optional pointer/key/deactivate hooks safely', () => {
      const ctx = makeContext('edit');
      const evt = options.pointerDownEvent ?? createScenePointerEvent();
      tool.onPointerMove?.(evt, ctx);
      tool.onDoubleClick?.(evt, ctx);
      if (tool.onKeyDown) {
        expect(typeof tool.onKeyDown(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(
          'boolean'
        );
      }
      tool.onModifiersChanged?.(EMPTY_MODIFIERS, ctx);
      tool.onDeactivate?.(ctx);
      tool.onCancel?.(ctx);
    });

    it('handles pointer gestures cleanly: cancel leaves scene untouched, up commits at most once', () => {
      const down = options.pointerDownEvent ?? createScenePointerEvent({ point: { x: 20, y: 20 } });
      const move = options.moveEvent ?? createScenePointerEvent({ point: { x: 120, y: 90 } });
      const up = options.upEvent ?? move;

      const cancelCtx = makeContext('edit');
      const initialScene = cancelCtx.getScene();
      const cancelGesture = tool.onPointerDown(down, cancelCtx);
      if (options.expectGestureOnPointerDown) {
        expect(cancelGesture).not.toBeNull();
      }
      if (cancelGesture) {
        cancelGesture.move(move);
        cancelGesture.modifiersChanged({ shift: true, ctrl: false, meta: false, alt: false });
        cancelGesture.cancel();
        expect(cancelCtx.getCommitCount()).toBe(0);
        expect(areWhiteboardScenesEquivalent(cancelCtx.getScene(), initialScene)).toBe(true);
      }

      const commitCtx = makeContext('edit');
      const commitGesture = tool.onPointerDown(down, commitCtx);
      if (commitGesture) {
        commitGesture.move(move);
        commitGesture.modifiersChanged({ shift: false, ctrl: false, meta: false, alt: false });
        commitGesture.up(up);
        expect(commitCtx.getCommitCount()).toBeLessThanOrEqual(1);
      }
    });

    it('never commits scene mutations in view mode', () => {
      const viewCtx = makeContext('view');
      const down = options.pointerDownEvent ?? createScenePointerEvent({ point: { x: 20, y: 20 } });
      const move = options.moveEvent ?? createScenePointerEvent({ point: { x: 100, y: 80 } });
      const gesture = tool.onPointerDown(down, viewCtx);
      if (!tool.allowInViewMode) {
        expect(gesture).toBeNull();
      }
      if (gesture) {
        gesture.move(move);
        gesture.up(move);
      }
      expect(viewCtx.getCommitCount()).toBe(0);
    });
  });
}
