import { describe, expect, it } from 'vitest';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createHandTool } from './hand';

describeToolContract(createHandTool(), { expectGestureOnPointerDown: true });

describe('createHandTool', () => {
  it('pans viewport in edit and view modes without committing, and respects allowNavigation', () => {
    const tool = createHandTool();
    const viewCtx = createMockEditorContext({
      mode: 'view',
      allowNavigation: true,
      viewport: { scrollX: 10, scrollY: 20, zoom: 2 }
    });

    expect(tool.getCursor(createScenePointerEvent(), viewCtx)).toBe('grab');
    const g = tool.onPointerDown(
      createScenePointerEvent({ screenPoint: { x: 100, y: 100 } }),
      viewCtx
    );
    expect(g).not.toBeNull();
    g?.move(createScenePointerEvent({ screenPoint: { x: 140, y: 80 } }));
    expect(viewCtx.getViewport()).toEqual({ scrollX: 30, scrollY: 10, zoom: 2 });
    g?.cancel();
    expect(viewCtx.getViewport()).toEqual({ scrollX: 10, scrollY: 20, zoom: 2 });
    expect(viewCtx.getCommitCount()).toBe(0);

    const lockedNavCtx = createMockEditorContext({ mode: 'view', allowNavigation: false });
    expect(tool.getCursor(createScenePointerEvent(), lockedNavCtx)).toBe('default');
    expect(tool.onPointerDown(createScenePointerEvent(), lockedNavCtx)).toBeNull();
  });
});
