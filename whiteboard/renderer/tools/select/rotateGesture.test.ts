import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { resolveBindingPoint } from '@ext/whiteboard/renderer/core/binding';
import { boundsCenter } from '@ext/whiteboard/renderer/core/geometry';
import { getRotationHandleGeometry } from '@ext/whiteboard/renderer/core/handles';
import {
  createKeyInput,
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import {
  arrowElement,
  rectangleElement,
  registerBuiltInElements,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createSelectTool } from '../select';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

describe('rotation gesture in select tool', () => {
  it('ignores click without move, rotates via drafts, commits once on release, snaps with Shift, and cancels on Escape', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = rectangleElement.createDefault({
      id: 'r1',
      x: 100,
      y: 100,
      width: 100,
      height: 60
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1]
      },
      selection: ['r1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    const { handleCenter } = getRotationHandleGeometry(
      { x: r1.x, y: r1.y, width: r1.width, height: r1.height },
      1,
      0
    );

    expect(tool.getCursor(createScenePointerEvent({ point: handleCenter }), ctx)).toBe('grab');

    // Click without movement: zero commits
    const clickG = tool.onPointerDown(createScenePointerEvent({ point: handleCenter }), ctx);
    expect(clickG).not.toBeNull();
    expect(tool.getCursor(createScenePointerEvent({ point: handleCenter }), ctx)).toBe('grabbing');
    clickG?.up(createScenePointerEvent({ point: handleCenter }));
    expect(ctx.getCommitCount()).toBe(0);
    expect(ctx.getRotationFrame()).toBeUndefined();
    expect(tool.getCursor(createScenePointerEvent({ point: handleCenter }), ctx)).toBe('grab');

    // Drag +90 deg clockwise around (150, 130) -> pointer at (200, 130)
    const dragG = tool.onPointerDown(createScenePointerEvent({ point: handleCenter }), ctx);
    dragG?.move(createScenePointerEvent({ point: { x: 200, y: 130 } }));
    expect(ctx.getCommitCount()).toBe(0);
    expect((ctx.getDraftElements()?.get('r1') as RectangleElement).angle).toBeCloseTo(
      Math.PI / 2,
      5
    );
    expect(ctx.getRotationFrame()?.angle).toBeCloseTo(Math.PI / 2, 5);

    // Holding Shift near 42 deg snaps to 45 deg
    const center = boundsCenter({ x: 100, y: 100, width: 100, height: 60 });
    const deg42 = ((42 - 90) * Math.PI) / 180;
    const pt42 = { x: center.x + Math.cos(deg42) * 50, y: center.y + Math.sin(deg42) * 50 };
    dragG?.move(createScenePointerEvent({ point: pt42, modifiers: { shift: true } }));
    expect((ctx.getDraftElements()?.get('r1') as RectangleElement).angle).toBeCloseTo(
      Math.PI / 4,
      5
    );

    dragG?.up(createScenePointerEvent({ point: pt42, modifiers: { shift: true } }));
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getRotationFrame()).toBeUndefined();
    expect((ctx.getElement('r1') as RectangleElement).angle).toBeCloseTo(Math.PI / 4, 5);

    // Escape cancels active rotation gesture cleanly
    const { handleCenter: rotatedHandle } = getRotationHandleGeometry(
      { x: 100, y: 100, width: 100, height: 60 },
      1,
      Math.PI / 4
    );
    const cancelG = tool.onPointerDown(createScenePointerEvent({ point: rotatedHandle }), ctx);
    cancelG?.move(createScenePointerEvent({ point: { x: 150, y: 200 } }));
    expect(ctx.getDraftElements()).toBeDefined();
    cancelG?.cancel();
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getRotationFrame()).toBeUndefined();
    expect(ctx.getCommitCount()).toBe(1);
    expect((ctx.getElement('r1') as RectangleElement).angle).toBeCloseTo(Math.PI / 4, 5);
  });

  it('freezes group start frame without wobbling and updates bound arrows live across multiple moves', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });

    const r1 = rectangleElement.createDefault({ id: 'r1', x: 0, y: 0, width: 80, height: 40 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 160, y: 0, width: 80, height: 40 });
    const lbl1 = {
      ...textElement.createDefault({
        id: 'lbl1',
        x: 8,
        y: 8,
        width: 64,
        height: 24,
        text: 'A',
        containerId: 'r1'
      })
    };
    const startPt = resolveBindingPoint(r1, rectangleElement, {
      elementId: 'r1',
      anchor: [1, 0.5],
      mode: 'orbit',
      axis: 'horizontal'
    });
    const boundArrow: ArrowElement = arrowElement.createDefault({
      id: 'a1',
      x: startPt.x,
      y: startPt.y,
      points: [
        [0, 0],
        [0, 100]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' }
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, lbl1, r2, boundArrow]
      },
      selection: ['r1', 'r2']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Combined bounds: x: 0..240, y: 0..40 -> center (120, 20)
    const startBounds = { x: 0, y: 0, width: 240, height: 40 };
    const { handleCenter } = getRotationHandleGeometry(startBounds, 1, 0);
    const g = tool.onPointerDown(createScenePointerEvent({ point: handleCenter }), ctx);
    expect(g).not.toBeNull();

    // Move 1: 45 deg clockwise
    g?.move(createScenePointerEvent({ point: { x: 170, y: -30 } }));
    expect(ctx.getRotationFrame()?.bounds).toEqual(startBounds);
    expect(ctx.getRotationFrame()?.angle).toBeCloseTo(Math.PI / 4, 5);

    // Move 2: 90 deg clockwise -> frame bounds STILL frozen to startBounds!
    g?.move(createScenePointerEvent({ point: { x: 170, y: 20 } }));
    expect(ctx.getRotationFrame()?.bounds).toEqual(startBounds);
    expect(ctx.getRotationFrame()?.angle).toBeCloseTo(Math.PI / 2, 5);

    const draftArrow = ctx.getDraftElements()?.get('a1') as ArrowElement;
    expect(draftArrow.startBinding?.axis).toBe('vertical');

    g?.up(createScenePointerEvent({ point: { x: 170, y: 20 } }));
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getRotationFrame()).toBeUndefined();
    const finalR1 = ctx.getElement('r1') as RectangleElement;
    const finalR2 = ctx.getElement('r2') as RectangleElement;
    expect(finalR1.angle).toBeCloseTo(Math.PI / 2, 5);
    expect(finalR2.angle).toBeCloseTo(Math.PI / 2, 5);
    expect(
      boundsCenter({ x: finalR1.x, y: finalR1.y, width: finalR1.width, height: finalR1.height })
    ).toEqual({
      x: 120,
      y: -60
    });
    expect(
      boundsCenter({ x: finalR2.x, y: finalR2.y, width: finalR2.width, height: finalR2.height })
    ).toEqual({
      x: 120,
      y: 100
    });
    expect(tool.onKeyDown?.(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(true);
  });
});
