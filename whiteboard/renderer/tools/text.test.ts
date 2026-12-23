import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { rectangleElement, registerBuiltInElements } from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createTextTool } from './text';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

const registry = makeRegistry();

describeToolContract(createTextTool({ elements: registry }), {
  expectGestureOnPointerDown: true
});

describe('createTextTool', () => {
  it('click creates pending auto-width text, drag creates wrapped text, and click on empty shape adds centred label', () => {
    const textTool = createTextTool({ elements: registry });
    const rect = rectangleElement.createDefault({
      id: 'r1',
      x: 200,
      y: 200,
      width: 120,
      height: 80
    });
    const ctx = createMockEditorContext({
      activeToolId: 'text',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    // 1. Click empty canvas -> autoResize: true pending text
    const gClick = textTool.onPointerDown(
      createScenePointerEvent({ point: { x: 40, y: 50 } }),
      ctx
    );
    gClick?.up(createScenePointerEvent({ point: { x: 40, y: 50 } }));
    expect(ctx.getCommitCount()).toBe(0);
    const pendingAuto = ctx.getPreviewElements()[0] as TextElement;
    expect(pendingAuto).toMatchObject({ type: 'text', x: 40, y: 50, autoResize: true });
    expect(ctx.getEditingTextId()).toBe(pendingAuto.id);
    expect(ctx.getActiveToolId()).toBe('select');
    ctx.finishTextEdit(false);
    ctx.setPreviewElements([]);

    // 2. Drag on canvas -> wrapped text (autoResize: false)
    ctx.setActiveTool('text');
    const gDrag = textTool.onPointerDown(
      createScenePointerEvent({ point: { x: 10, y: 10 }, screenPoint: { x: 10, y: 10 } }),
      ctx
    );
    gDrag?.move(
      createScenePointerEvent({ point: { x: 160, y: 60 }, screenPoint: { x: 160, y: 60 } })
    );
    expect(ctx.getMarquee()).toEqual({ x: 10, y: 10, width: 150, height: 50 });
    gDrag?.up(
      createScenePointerEvent({ point: { x: 160, y: 60 }, screenPoint: { x: 160, y: 60 } })
    );
    expect(ctx.getMarquee()).toBeUndefined();
    const pendingWrapped = ctx.getPreviewElements()[0] as TextElement;
    expect(pendingWrapped).toMatchObject({
      type: 'text',
      x: 10,
      y: 10,
      width: 150,
      height: 50,
      autoResize: false
    });
    ctx.finishTextEdit(false);
    ctx.setPreviewElements([]);

    // 3. Click inside transparent empty shape -> centred label bound to r1
    ctx.setActiveTool('text');
    const gShape = textTool.onPointerDown(
      createScenePointerEvent({ point: { x: 260, y: 240 }, screenPoint: { x: 260, y: 240 } }),
      ctx
    );
    gShape?.up(
      createScenePointerEvent({ point: { x: 260, y: 240 }, screenPoint: { x: 260, y: 240 } })
    );
    const pendingLabel = ctx.getPreviewElements()[0] as TextElement;
    expect(pendingLabel).toMatchObject({
      type: 'text',
      containerId: 'r1',
      align: 'center',
      verticalAlign: 'middle',
      autoResize: false
    });
  });
});
