import { describe, expect, it } from 'vitest';
import { WHITEBOARD_FORMAT_VERSION, WHITEBOARD_SCENE_TYPE } from '@ext/whiteboard/shared/format';
import {
  rectangleElement,
  registerBuiltInElements,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createEraserTool } from './eraser';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

const registry = makeRegistry();

describeToolContract(createEraserTool({ elements: registry }), {
  expectGestureOnPointerDown: true
});

describe('createEraserTool', () => {
  it('sweeps across elements, deletes hit containers and bound labels in one commit, and stays active', () => {
    const eraser = createEraserTool({ elements: registry });
    const r1 = rectangleElement.createDefault({
      id: 'r1',
      x: 50,
      y: 50,
      width: 80,
      height: 60,
      style: { fill: 'blue' }
    });
    const lbl1 = {
      ...textElement.createDefault({ id: 'lbl1', x: 60, y: 70, text: 'Box', containerId: 'r1' }),
      width: 60,
      height: 20
    };
    const r2 = rectangleElement.createDefault({
      id: 'r2',
      x: 200,
      y: 50,
      width: 80,
      height: 60,
      style: { fill: 'green' }
    });

    const ctx = createMockEditorContext({
      activeToolId: 'eraser',
      selection: ['r1'],
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, lbl1, r2]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    // Drag across r1 (outside lbl1) and r2 in one fast sweep
    const g = eraser.onPointerDown(createScenePointerEvent({ point: { x: 60, y: 60 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 240, y: 80 } }));
    expect(ctx.getCommitCount()).toBe(0);
    g?.up(createScenePointerEvent({ point: { x: 240, y: 80 } }));

    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getElements()).toEqual([]);
    expect(ctx.getSelection()).toEqual([]);
    expect(ctx.getActiveToolId()).toBe('eraser');
  });

  it('does not commit on empty drag or cancel', () => {
    const eraser = createEraserTool({ elements: registry });
    const r1 = rectangleElement.createDefault({
      id: 'r1',
      x: 50,
      y: 50,
      width: 80,
      height: 60,
      style: { fill: 'blue' }
    });
    const ctx = createMockEditorContext({
      activeToolId: 'eraser',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    const gEmpty = eraser.onPointerDown(createScenePointerEvent({ point: { x: 0, y: 0 } }), ctx);
    gEmpty?.move(createScenePointerEvent({ point: { x: 20, y: 20 } }));
    gEmpty?.up(createScenePointerEvent({ point: { x: 20, y: 20 } }));
    expect(ctx.getCommitCount()).toBe(0);

    const gCancel = eraser.onPointerDown(createScenePointerEvent({ point: { x: 80, y: 80 } }), ctx);
    gCancel?.cancel();
    expect(ctx.getCommitCount()).toBe(0);
    expect(ctx.getElements()).toHaveLength(1);
  });
});
