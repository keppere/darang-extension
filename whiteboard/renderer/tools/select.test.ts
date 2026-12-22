import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type RectangleElement,
  type UnknownElement
} from '@ext/whiteboard/shared/format';
import { parseArrowElement, parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { resolveBindingPoint } from '@ext/whiteboard/renderer/core/binding';
import {
  boundsCenter,
  boundsContainsPoint,
  boundsFromPoints,
  distanceToSegment,
  toWorldPoint
} from '@ext/whiteboard/renderer/core/geometry';
import { BOX_HANDLES, getBoxHandlePoints } from '@ext/whiteboard/renderer/core/handles';
import {
  createKeyInput,
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import {
  arrowElement,
  drawElement,
  rectangleElement,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { BoxHandle, ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { describeToolContract } from './contractTest';
import { createSelectTool } from './select';

const fakeRectDef: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: { styles: ['stroke', 'fill'], bindable: true, labelable: true, handles: 'box' },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
  }),
  parse: parseRectangleElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tol) =>
    boundsContainsPoint({ x: el.x, y: el.y, width: el.width, height: el.height }, pt, tol),
  resize: (el, change, env) => rectangleElement.resize(el, change, env),
  draw: () => []
};

const fakeArrowDef: ElementDefinition<ArrowElement> = {
  type: 'arrow',
  capabilities: { styles: ['stroke'], bindable: false, labelable: true, handles: 'endpoints' },
  createDefault: input => ({
    id: input.id,
    type: 'arrow',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 0,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style },
    points: [
      [0, 0],
      [input.width ?? 100, input.height ?? 0]
    ],
    startHead: 'none',
    endHead: 'arrow'
  }),
  parse: parseArrowElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tol) => {
    const start = { x: el.x + el.points[0][0], y: el.y + el.points[0][1] };
    const end = {
      x: el.x + el.points[el.points.length - 1][0],
      y: el.y + el.points[el.points.length - 1][1]
    };
    return distanceToSegment(pt, start, end) <= tol;
  },
  resize: (el, change) => {
    if (change.kind !== 'endpoint') return el;
    const start = { x: el.x + el.points[0][0], y: el.y + el.points[0][1] };
    const end = {
      x: el.x + el.points[el.points.length - 1][0],
      y: el.y + el.points[el.points.length - 1][1]
    };
    const nextStart = change.handle === 'start' ? change.point : start;
    const nextEnd = change.handle === 'end' ? change.point : end;
    const box = boundsFromPoints([nextStart, nextEnd]);
    return {
      ...el,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      points: [
        [nextStart.x - box.x, nextStart.y - box.y],
        [nextEnd.x - box.x, nextEnd.y - box.y]
      ]
    };
  },
  draw: () => []
};

function makeFakeRegistry() {
  const reg = createElementRegistry();
  reg.register(fakeRectDef);
  reg.register(fakeArrowDef);
  return reg;
}

describeToolContract(createSelectTool({ elements: makeFakeRegistry() }), {
  expectGestureOnPointerDown: true
});

describe('createSelectTool', () => {
  it('supports click, shift-click toggle and Escape clear without committing', () => {
    const elements = makeFakeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 10, width: 50, height: 50 });
    const r2 = fakeRectDef.createDefault({ id: 'r2', x: 100, y: 10, width: 50, height: 50 });
    const unknown: UnknownElement = {
      id: 'u1',
      type: 'unknown-type',
      x: 200,
      y: 10,
      width: 40,
      height: 40
    };

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2, unknown]
      }
    });

    // Click r1
    const g1 = tool.onPointerDown(createScenePointerEvent({ point: { x: 25, y: 25 } }), ctx);
    g1?.up(createScenePointerEvent({ point: { x: 25, y: 25 } }));
    expect(ctx.getSelection()).toEqual(['r1']);
    expect(ctx.getCommitCount()).toBe(0);

    // Shift-click r2 adds it
    const g2 = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 120, y: 25 }, modifiers: { shift: true } }),
      ctx
    );
    g2?.up(createScenePointerEvent({ point: { x: 120, y: 25 }, modifiers: { shift: true } }));
    expect(ctx.getSelection()).toEqual(['r1', 'r2']);

    // Shift-click r1 removes it
    const g3 = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 25, y: 25 }, modifiers: { shift: true } }),
      ctx
    );
    g3?.up(createScenePointerEvent({ point: { x: 25, y: 25 }, modifiers: { shift: true } }));
    expect(ctx.getSelection()).toEqual(['r2']);

    // Unknown element cannot be hit/edited
    const gUnknown = tool.onPointerDown(createScenePointerEvent({ point: { x: 210, y: 25 } }), ctx);
    gUnknown?.up(createScenePointerEvent({ point: { x: 210, y: 25 } }));
    expect(ctx.getSelection()).toEqual([]);

    // Escape clears selection
    ctx.setSelection(['r1']);
    expect(tool.onKeyDown?.(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(true);
    expect(ctx.getSelection()).toEqual([]);
  });

  it('marquee selects only fully contained elements', () => {
    const elements = makeFakeRegistry();
    const tool = createSelectTool({ elements });
    const inside = fakeRectDef.createDefault({ id: 'in', x: 20, y: 20, width: 40, height: 40 });
    const partial = fakeRectDef.createDefault({ id: 'part', x: 80, y: 20, width: 60, height: 40 });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [inside, partial]
      }
    });

    const g = tool.onPointerDown(createScenePointerEvent({ point: { x: 0, y: 0 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 100, y: 100 } }));
    expect(ctx.getMarquee()).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    expect(ctx.getSelection()).toEqual(['in']);
    g?.up(createScenePointerEvent({ point: { x: 100, y: 100 } }));
    expect(ctx.getMarquee()).toBeUndefined();
    expect(ctx.getCommitCount()).toBe(0);
  });

  it('moves selection via drafts and commits once on pointerup', () => {
    const elements = makeFakeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 20, width: 60, height: 40 });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1]
      }
    });

    const g = tool.onPointerDown(createScenePointerEvent({ point: { x: 30, y: 40 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 55.126, y: 70.334 } }));
    expect(ctx.getDraftElements()?.get('r1')).toMatchObject({ x: 35.126, y: 50.334 });
    expect(ctx.getCommitCount()).toBe(0);

    g?.up(createScenePointerEvent({ point: { x: 55.126, y: 70.334 } }));
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getElement('r1')).toMatchObject({ x: 35.13, y: 50.33 });
  });

  it('resizes via box handles and endpoint handles and supports cancel', () => {
    const elements = makeFakeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 100, y: 100, width: 80, height: 40 });
    const a1 = fakeArrowDef.createDefault({ id: 'a1', x: 10, y: 10, width: 60, height: 20 });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, a1]
      },
      selection: ['r1']
    });

    // Cursor over se handle
    expect(tool.getCursor(createScenePointerEvent({ point: { x: 180, y: 140 } }), ctx)).toBe(
      'nwse-resize'
    );

    // Drag se handle with Shift aspect lock
    const resizeG = tool.onPointerDown(createScenePointerEvent({ point: { x: 180, y: 140 } }), ctx);
    resizeG?.move(
      createScenePointerEvent({ point: { x: 220, y: 220 }, modifiers: { shift: true } })
    );
    expect(ctx.getDraftElements()?.get('r1')).toBeDefined();
    resizeG?.up(createScenePointerEvent({ point: { x: 220, y: 220 }, modifiers: { shift: true } }));
    expect(ctx.getCommitCount()).toBe(1);
    const resizedRect = ctx.getElement('r1')!;
    expect(resizedRect.width / resizedRect.height).toBeCloseTo(2, 2);

    // Endpoint resize on arrow
    ctx.setSelection(['a1']);
    const endG = tool.onPointerDown(createScenePointerEvent({ point: { x: 70, y: 30 } }), ctx);
    endG?.move(createScenePointerEvent({ point: { x: 110, y: 50 } }));
    expect(ctx.getDraftElements()?.get('a1')).toMatchObject({ width: 100, height: 40 });
    endG?.up(createScenePointerEvent({ point: { x: 110, y: 50 } }));
    expect(ctx.getCommitCount()).toBe(2);
    expect(ctx.getElement('a1')).toMatchObject({ width: 100, height: 40 });
  });

  it('passes raw signed bounds to real elements across flips, fromCenter, and rotation', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(drawElement);

    const rect = rectangleElement.createDefault({
      id: 'r1',
      x: 100,
      y: 100,
      width: 80,
      height: 40
    });
    const stroke = drawElement.createDefault({
      id: 'd1',
      x: 100,
      y: 200,
      points: [
        [0, 0],
        [40, 20]
      ]
    });
    const rotated = {
      ...rectangleElement.createDefault({ id: 'rot1', x: 300, y: 100, width: 80, height: 40 }),
      angle: Math.PI / 2
    };

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, stroke, rotated]
      },
      selection: ['d1']
    });

    // Flip draw stroke by dragging se past nw
    const seFlip = tool.onPointerDown(createScenePointerEvent({ point: { x: 140, y: 220 } }), ctx);
    seFlip?.move(createScenePointerEvent({ point: { x: 60, y: 180 } }));
    seFlip?.up(createScenePointerEvent({ point: { x: 60, y: 180 } }));
    const flipped = ctx.getElement('d1');
    expect(
      flipped && flipped.type === 'draw' && 'points' in flipped ? flipped.points[0] : undefined
    ).toEqual([40, 20]);
    expect(
      flipped && flipped.type === 'draw' && 'points' in flipped ? flipped.points[1] : undefined
    ).toEqual([0, 0]);

    // Alt (fromCenter) dragged past center should keep minimum bounds rather than collapsing to 0x0
    ctx.setSelection(['r1']);
    const centerResize = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 100, y: 100 } }),
      ctx
    );
    centerResize?.move(
      createScenePointerEvent({ point: { x: 140, y: 120 }, modifiers: { alt: true } })
    );
    centerResize?.up(
      createScenePointerEvent({ point: { x: 140, y: 120 }, modifiers: { alt: true } })
    );
    const afterAlt = ctx.getElement('r1')!;
    expect(afterAlt.width).toBeGreaterThanOrEqual(1);
    expect(afterAlt.height).toBeGreaterThanOrEqual(1);

    // Rotated element handle hit testing uses unrotated box + angle (se handle rotated 90deg -> x:320, y:160)
    ctx.setSelection(['rot1']);
    expect(tool.getCursor(createScenePointerEvent({ point: { x: 320, y: 160 } }), ctx)).toBe(
      'nesw-resize'
    );
    const rotDrag = tool.onPointerDown(createScenePointerEvent({ point: { x: 320, y: 160 } }), ctx);
    expect(rotDrag).not.toBeNull();
    rotDrag?.cancel();
  });

  it('resolves bound labels to containers, excludes bound labels from marquee, and updates/unbinds arrows on move', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(arrowElement);
    elements.register(textElement);

    const rect = rectangleElement.createDefault({
      id: 'rect1',
      x: 100,
      y: 100,
      width: 100,
      height: 60
    });
    const label = {
      ...textElement.createDefault({ id: 'lbl1', x: 110, y: 120, text: 'Box' }),
      width: 40,
      height: 20,
      containerId: 'rect1'
    };
    const anchorPoint = resolveBindingPoint(rect, rectangleElement, {
      elementId: 'rect1',
      anchor: [1, 0.5],
      mode: 'orbit'
    });
    const arrow: ArrowElement = {
      ...arrowElement.createDefault({
        id: 'arr1',
        x: anchorPoint.x,
        y: anchorPoint.y,
        points: [
          [0, 0],
          [80, 0]
        ]
      }),
      startBinding: { elementId: 'rect1', anchor: [1, 0.5], mode: 'orbit' }
    };

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, label, arrow]
      }
    });

    // Clicking bound label selects & moves its container + label together and updates bound arrow draft
    const clickLabel = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 125, y: 130 } }),
      ctx
    );
    expect(ctx.getSelection()).toEqual(['rect1']);
    clickLabel?.move(createScenePointerEvent({ point: { x: 145, y: 150 } }));
    expect(ctx.getDraftElements()?.get('lbl1')).toMatchObject({ x: 130, y: 140 });
    const arrowDraft = ctx.getDraftElements()?.get('arr1');
    expect(arrowDraft && 'points' in arrowDraft).toBe(true);
    if (arrowDraft && 'points' in arrowDraft) {
      expect(arrowDraft.x + arrowDraft.points[0][0]).toBeCloseTo(anchorPoint.x + 20, 2);
      expect(arrowDraft.y + arrowDraft.points[0][1]).toBeCloseTo(anchorPoint.y + 20, 2);
    }
    clickLabel?.up(createScenePointerEvent({ point: { x: 145, y: 150 } }));

    // Marquee selects container only, never bound label
    ctx.setSelection([]);
    const marquee = tool.onPointerDown(createScenePointerEvent({ point: { x: 80, y: 80 } }), ctx);
    marquee?.move(createScenePointerEvent({ point: { x: 250, y: 210 } }));
    marquee?.up(createScenePointerEvent({ point: { x: 250, y: 210 } }));
    expect(ctx.getSelection()).toEqual(['rect1']);

    // Dragging the bound arrow body drops startBinding since rect1 is not dragged with it
    ctx.setSelection(['arr1']);
    const movedArrow = ctx.getElement('arr1')!;
    const dragArrow = tool.onPointerDown(
      createScenePointerEvent({ point: { x: movedArrow.x + 40, y: movedArrow.y } }),
      ctx
    );
    dragArrow?.move(
      createScenePointerEvent({ point: { x: movedArrow.x + 60, y: movedArrow.y + 10 } })
    );
    dragArrow?.up(
      createScenePointerEvent({ point: { x: movedArrow.x + 60, y: movedArrow.y + 10 } })
    );
    const afterArrowDrag = ctx.getElement('arr1');
    expect(afterArrowDrag?.type).toBe('arrow');
    expect(afterArrowDrag ? 'startBinding' in afterArrowDrag : true).toBe(false);
  });

  it('binds and unbinds arrow endpoints on endpoint drag with target highlight and Ctrl/Cmd override', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(arrowElement);

    const r1 = rectangleElement.createDefault({ id: 'r1', x: 200, y: 100, width: 80, height: 60 });
    const a1 = arrowElement.createDefault({
      id: 'a1',
      x: 50,
      y: 130,
      points: [
        [0, 0],
        [80, 0]
      ]
    });

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, a1]
      },
      selection: ['a1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Drag end handle onto r1 -> highlights and binds
    const g1 = tool.onPointerDown(createScenePointerEvent({ point: { x: 130, y: 130 } }), ctx);
    g1?.move(createScenePointerEvent({ point: { x: 204, y: 130 } }));
    expect(ctx.getBindingHighlight()?.elementId).toBe('r1');
    g1?.up(createScenePointerEvent({ point: { x: 204, y: 130 } }));
    expect(ctx.getBindingHighlight()).toBeUndefined();
    expect((ctx.getElement('a1') as ArrowElement).endBinding?.elementId).toBe('r1');

    // Drag end handle with Ctrl held -> disables binding & unbinds
    const boundArrow = ctx.getElement('a1') as ArrowElement;
    const endPt = {
      x: boundArrow.x + boundArrow.points[boundArrow.points.length - 1][0],
      y: boundArrow.y + boundArrow.points[boundArrow.points.length - 1][1]
    };
    const g2 = tool.onPointerDown(createScenePointerEvent({ point: endPt }), ctx);
    g2?.move(createScenePointerEvent({ point: { x: 204, y: 130 }, modifiers: { ctrl: true } }));
    expect(ctx.getBindingHighlight()).toBeUndefined();
    g2?.up(createScenePointerEvent({ point: { x: 204, y: 130 }, modifiers: { ctrl: true } }));
    expect((ctx.getElement('a1') as ArrowElement).endBinding).toBeUndefined();
  });

  it('snaps move and resize to visible elements with zoom scaling and disables with Ctrl/Cmd', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);

    const anchor = rectangleElement.createDefault({
      id: 'anchor',
      x: 200,
      y: 100,
      width: 80,
      height: 60,
      style: { fill: 'blue' }
    });
    const mover = rectangleElement.createDefault({
      id: 'mover',
      x: 50,
      y: 200,
      width: 80,
      height: 60,
      style: { fill: 'green' }
    });

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      viewport: { scrollX: 0, scrollY: 0, zoom: 2 },
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [anchor, mover]
      },
      selection: ['mover']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Move mover.x from 50 toward 200: 197 is within 8px/2 = 4 scene units -> snaps to 200
    const gMove = tool.onPointerDown(createScenePointerEvent({ point: { x: 90, y: 230 } }), ctx);
    gMove?.move(createScenePointerEvent({ point: { x: 237, y: 230 } }));
    expect(ctx.getDraftElements()?.get('mover')).toMatchObject({ x: 200, y: 200 });
    expect(ctx.getSnapGuides().some(g => g.axis === 'x' && g.position === 200)).toBe(true);

    // Holding Ctrl turns snapping off
    gMove?.modifiersChanged({ shift: false, ctrl: true, meta: false, alt: false });
    expect(ctx.getSnapGuides()).toEqual([]);
    expect(ctx.getDraftElements()?.get('mover')).toMatchObject({ x: 197, y: 200 });

    gMove?.up(createScenePointerEvent({ point: { x: 237, y: 230 } }));
    expect(ctx.getElement('mover')).toMatchObject({ x: 200, y: 200 });
    expect(ctx.getSnapGuides()).toEqual([]);

    // Resize mover right edge (280) -> snap to anchor right edge (280) after moving slightly
    const gResize = tool.onPointerDown(createScenePointerEvent({ point: { x: 280, y: 260 } }), ctx);
    gResize?.move(createScenePointerEvent({ point: { x: 277, y: 260 } }));
    expect(ctx.getSnapGuides().some(g => g.axis === 'x' && g.position === 280)).toBe(true);
    gResize?.up(createScenePointerEvent({ point: { x: 277, y: 260 } }));
    expect(ctx.getElement('mover')).toMatchObject({ width: 80 });
  });

  it('handles groups (click selects group, double-click enters, Ctrl/Cmd+click subselects, Escape leaves) and Alt+drag duplicate', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(textElement);

    const r1 = {
      ...rectangleElement.createDefault({
        id: 'r1',
        x: 20,
        y: 20,
        width: 60,
        height: 40,
        style: { fill: 'blue' }
      }),
      groupIds: ['g1']
    };
    const r2 = {
      ...rectangleElement.createDefault({
        id: 'r2',
        x: 120,
        y: 20,
        width: 60,
        height: 40,
        style: { fill: 'green' }
      }),
      groupIds: ['g1']
    };
    const lbl1 = {
      ...textElement.createDefault({ id: 'lbl1', x: 30, y: 30, text: 'One', containerId: 'r1' }),
      width: 40,
      height: 20,
      groupIds: ['g1']
    };

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, lbl1, r2]
      }
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Click r1 selects entire group [r1, r2]
    const gClick = tool.onPointerDown(createScenePointerEvent({ point: { x: 50, y: 40 } }), ctx);
    gClick?.up(createScenePointerEvent({ point: { x: 50, y: 40 } }));
    expect(ctx.getSelection()).toEqual(['r1', 'r2']);
    expect(ctx.getEditingGroupId()).toBeUndefined();

    // Double-click r2 enters group g1 and selects r2
    tool.onDoubleClick?.(createScenePointerEvent({ point: { x: 150, y: 40 } }), ctx);
    expect(ctx.getEditingGroupId()).toBe('g1');
    expect(ctx.getSelection()).toEqual(['r2']);

    // Escape leaves group g1
    expect(tool.onKeyDown?.(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(true);
    expect(ctx.getEditingGroupId()).toBeUndefined();
    expect(ctx.getSelection()).toEqual(['r1', 'r2']);

    // Ctrl/Cmd+click selects inside group without entering
    const gSub = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 50, y: 40 }, modifiers: { ctrl: true } }),
      ctx
    );
    gSub?.up(createScenePointerEvent({ point: { x: 50, y: 40 }, modifiers: { ctrl: true } }));
    expect(ctx.getSelection()).toEqual(['r1']);
    expect(ctx.getEditingGroupId()).toBeUndefined();

    // Alt+drag group duplicates elements + bound label with remapped ids and groupIds
    ctx.setSelection(['r1', 'r2']);
    const gAlt = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 50, y: 40 }, modifiers: { alt: true } }),
      ctx
    );
    gAlt?.move(createScenePointerEvent({ point: { x: 50, y: 140 }, modifiers: { alt: true } }));
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getPreviewElements()).toHaveLength(3);
    gAlt?.up(createScenePointerEvent({ point: { x: 50, y: 140 }, modifiers: { alt: true } }));

    expect(ctx.getElements()).toHaveLength(6);
    const dupR1 = ctx.getElements()[3];
    const dupLbl = ctx.getElements()[4];
    expect(dupR1.id).not.toBe('r1');
    expect(dupR1.y).toBe(120);
    expect(dupR1.groupIds?.[0]).not.toBe('g1');
    expect(dupLbl.type).toBe('text');
    if (dupLbl.type === 'text' && 'containerId' in dupLbl) {
      expect(dupLbl.containerId).toBe(dupR1.id);
    }
    expect(ctx.getSelection()).toEqual([dupR1.id, ctx.getElements()[5].id]);
  });

  it('excludes bound arrows and arrow labels from move and resize snap targets, and disables endpoint binding with Shift', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(arrowElement);
    elements.register(textElement);

    const r1 = rectangleElement.createDefault({ id: 'r1', x: 100, y: 100, width: 80, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 300, y: 100, width: 80, height: 60 });
    const boundArrow: ArrowElement = {
      ...arrowElement.createDefault({
        id: 'a1',
        x: 180,
        y: 130,
        points: [
          [0, 0],
          [120, 0]
        ],
        startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' }
      }),
      width: 120,
      height: 0
    };
    const arrowLabel = {
      ...textElement.createDefault({
        id: 'albl',
        x: 200,
        y: 120,
        text: 'Link',
        containerId: 'a1',
        labelPosition: 0.5
      }),
      width: 40,
      height: 20
    };

    const tool = createSelectTool({ elements });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2, boundArrow, arrowLabel]
      },
      selection: ['r1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Dragging r1 3px right should not snap against its own bound arrow or arrow label
    const gMove = tool.onPointerDown(createScenePointerEvent({ point: { x: 140, y: 130 } }), ctx);
    gMove?.move(createScenePointerEvent({ point: { x: 143, y: 130 } }));
    expect(ctx.getSnapGuides()).toEqual([]);
    gMove?.up(createScenePointerEvent({ point: { x: 143, y: 130 } }));

    // Resizing r1 bottom-right corner slightly should likewise ignore bound arrow + arrow label
    const gResize = tool.onPointerDown(createScenePointerEvent({ point: { x: 183, y: 160 } }), ctx);
    gResize?.move(createScenePointerEvent({ point: { x: 186, y: 162 } }));
    expect(ctx.getSnapGuides()).toEqual([]);
    gResize?.up(createScenePointerEvent({ point: { x: 186, y: 162 } }));

    // Dragging boundArrow end handle with Shift over r2 omits binding in both preview and commit
    ctx.setSelection(['a1']);
    const gEnd = tool.onPointerDown(createScenePointerEvent({ point: { x: 300, y: 130 } }), ctx);
    gEnd?.move(createScenePointerEvent({ point: { x: 305, y: 130 }, modifiers: { shift: true } }));
    expect(ctx.getBindingHighlight()).toBeUndefined();
    const draftArrow = ctx.getDraftElements()?.get('a1') as ArrowElement;
    expect(draftArrow.endBinding).toBeUndefined();
    gEnd?.up(createScenePointerEvent({ point: { x: 305, y: 130 }, modifiers: { shift: true } }));
    expect((ctx.getElement('a1') as ArrowElement).endBinding).toBeUndefined();
  });

  it('pins the opposite handle (or center with Alt) when resizing rotated shapes, text, and draw elements across flips and Shift', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(textElement);
    elements.register(drawElement);

    const tool = createSelectTool({ elements });
    const oppositeOf: Record<BoxHandle, BoxHandle> = {
      nw: 'se',
      n: 's',
      ne: 'sw',
      e: 'w',
      se: 'nw',
      s: 'n',
      sw: 'ne',
      w: 'e'
    };

    // 1. Every handle (corners + edges) keeps its opposite handle fixed on a rotated rectangle
    for (const handle of BOX_HANDLES) {
      const rect = {
        ...rectangleElement.createDefault({ id: 'r1', x: 100, y: 100, width: 100, height: 60 }),
        angle: Math.PI / 6
      };
      const startHandles = getBoxHandlePoints(
        { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        rect.angle
      );
      const opp = oppositeOf[handle];
      const expectedAnchor = startHandles[opp];

      const ctx = createMockEditorContext({
        scene: {
          type: WHITEBOARD_SCENE_TYPE,
          version: WHITEBOARD_FORMAT_VERSION,
          elements: [rect]
        },
        selection: ['r1']
      });
      ctx.getElementDefinition = type => elements.get(type);

      const g = tool.onPointerDown(createScenePointerEvent({ point: startHandles[handle] }), ctx);
      g?.move(
        createScenePointerEvent({
          point: { x: startHandles[handle].x + 24, y: startHandles[handle].y + 18 }
        })
      );
      g?.up(
        createScenePointerEvent({
          point: { x: startHandles[handle].x + 24, y: startHandles[handle].y + 18 }
        })
      );
      const after = ctx.getElement('r1')!;
      const afterHandles = getBoxHandlePoints(
        { x: after.x, y: after.y, width: after.width, height: after.height },
        after.angle
      );
      expect(afterHandles[opp].x).toBeCloseTo(expectedAnchor.x, 1);
      expect(afterHandles[opp].y).toBeCloseTo(expectedAnchor.y, 1);
    }

    // 2. Shift (aspect) + Alt (fromCenter) + flips on rotated rect, text, and draw
    const rotRect = {
      ...rectangleElement.createDefault({ id: 'rr', x: 200, y: 150, width: 100, height: 50 }),
      angle: Math.PI / 4
    };
    const rotText = {
      ...textElement.createDefault({
        id: 'rt',
        x: 200,
        y: 300,
        width: 120,
        height: 25,
        text: 'Hello rotated world',
        autoResize: true
      }),
      angle: Math.PI / 5
    };
    const rotDraw = {
      ...drawElement.createDefault({
        id: 'rd',
        x: 400,
        y: 150,
        points: [
          [0, 0],
          [80, 40]
        ]
      }),
      angle: Math.PI / 3
    };

    const ctx2 = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rotRect, rotText, rotDraw]
      },
      selection: ['rr']
    });
    ctx2.getElementDefinition = type => elements.get(type);

    // Shift + Alt on rotated rect keeps center fixed and preserves 2:1 aspect ratio
    const rrHandles = getBoxHandlePoints(
      { x: rotRect.x, y: rotRect.y, width: rotRect.width, height: rotRect.height },
      rotRect.angle
    );
    const rrCenterBefore = boundsCenter({
      x: rotRect.x,
      y: rotRect.y,
      width: rotRect.width,
      height: rotRect.height
    });
    const gShiftAlt = tool.onPointerDown(createScenePointerEvent({ point: rrHandles.se }), ctx2);
    gShiftAlt?.up(
      createScenePointerEvent({
        point: { x: rrHandles.se.x + 30, y: rrHandles.se.y + 60 },
        modifiers: { shift: true, alt: true }
      })
    );
    const rrAfter = ctx2.getElement('rr')!;
    expect(rrAfter.width / rrAfter.height).toBeCloseTo(2, 2);
    expect(
      boundsCenter({ x: rrAfter.x, y: rrAfter.y, width: rrAfter.width, height: rrAfter.height }).x
    ).toBeCloseTo(rrCenterBefore.x, 1);
    expect(
      boundsCenter({ x: rrAfter.x, y: rrAfter.y, width: rrAfter.width, height: rrAfter.height }).y
    ).toBeCloseTo(rrCenterBefore.y, 1);

    // Rotated text narrowed via 'e' handle re-wraps and keeps 'w' handle fixed
    ctx2.setSelection(['rt']);
    const rtHandles = getBoxHandlePoints(
      { x: rotText.x, y: rotText.y, width: rotText.width, height: rotText.height },
      rotText.angle
    );
    const gTextE = tool.onPointerDown(createScenePointerEvent({ point: rtHandles.e }), ctx2);
    gTextE?.up(
      createScenePointerEvent({
        point: {
          x: rtHandles.w.x + (rtHandles.e.x - rtHandles.w.x) * 0.4,
          y: rtHandles.w.y + (rtHandles.e.y - rtHandles.w.y) * 0.4
        }
      })
    );
    const rtAfter = ctx2.getElement('rt')!;
    expect(rtAfter.height).toBeGreaterThan(25);
    const rtHandlesAfter = getBoxHandlePoints(
      { x: rtAfter.x, y: rtAfter.y, width: rtAfter.width, height: rtAfter.height },
      rtAfter.angle
    );
    expect(rtHandlesAfter.w.x).toBeCloseTo(rtHandles.w.x, 1);
    expect(rtHandlesAfter.w.y).toBeCloseTo(rtHandles.w.y, 1);

    // Rotated draw flipped past 'nw' along both local axes via 'se' pins old 'nw' onto new 'se'
    ctx2.setSelection(['rd']);
    const rdBox = { x: rotDraw.x, y: rotDraw.y, width: rotDraw.width, height: rotDraw.height };
    const rdHandles = getBoxHandlePoints(rdBox, rotDraw.angle);
    const doubleFlipTarget = toWorldPoint({ x: -30, y: -30 }, rdBox, rotDraw.angle);
    const gDrawFlip = tool.onPointerDown(createScenePointerEvent({ point: rdHandles.se }), ctx2);
    gDrawFlip?.up(createScenePointerEvent({ point: doubleFlipTarget }));
    const rdAfter = ctx2.getElement('rd')!;
    const rdHandlesAfter = getBoxHandlePoints(
      { x: rdAfter.x, y: rdAfter.y, width: rdAfter.width, height: rdAfter.height },
      rdAfter.angle
    );
    expect(rdHandlesAfter.se.x).toBeCloseTo(rdHandles.nw.x, 1);
    expect(rdHandlesAfter.se.y).toBeCloseTo(rdHandles.nw.y, 1);

    // Single-axis X flip on rotated draw (past left edge only) pins old 'nw' onto new 'ne'
    const rdAfterBox = { x: rdAfter.x, y: rdAfter.y, width: rdAfter.width, height: rdAfter.height };
    const rdAfterHandles = getBoxHandlePoints(rdAfterBox, rdAfter.angle);
    const singleXFlipTarget = toWorldPoint(
      { x: -25, y: rdAfterBox.height * 0.5 },
      rdAfterBox,
      rdAfter.angle
    );
    const gDrawFlipX = tool.onPointerDown(
      createScenePointerEvent({ point: rdAfterHandles.se }),
      ctx2
    );
    gDrawFlipX?.up(createScenePointerEvent({ point: singleXFlipTarget }));
    const rdAfterX = ctx2.getElement('rd')!;
    const rdHandlesAfterX = getBoxHandlePoints(
      { x: rdAfterX.x, y: rdAfterX.y, width: rdAfterX.width, height: rdAfterX.height },
      rdAfterX.angle
    );
    expect(rdHandlesAfterX.ne.x).toBeCloseTo(rdAfterHandles.nw.x, 1);
    expect(rdHandlesAfterX.ne.y).toBeCloseTo(rdAfterHandles.nw.y, 1);
  });

  it('marquee-selects and snaps moving rotated elements', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    const tool = createSelectTool({ elements });

    const anchor = rectangleElement.createDefault({
      id: 'a',
      x: 200,
      y: 100,
      width: 80,
      height: 40,
      style: { fill: 'blue' }
    });
    // Rotated 90 deg at (40, 200, 80, 40) -> center (80, 220), world AABB x in [60, 100], y in [180, 260]
    const rot = {
      ...rectangleElement.createDefault({
        id: 'rot',
        x: 40,
        y: 200,
        width: 80,
        height: 40,
        style: { fill: 'green' }
      }),
      angle: Math.PI / 2
    };
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [anchor, rot]
      }
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Marquee covering rotated AABB [60..100, 180..260] selects it
    const gm = tool.onPointerDown(createScenePointerEvent({ point: { x: 55, y: 175 } }), ctx);
    gm?.move(createScenePointerEvent({ point: { x: 105, y: 265 } }));
    gm?.up(createScenePointerEvent({ point: { x: 105, y: 265 } }));
    expect(ctx.getSelection()).toEqual(['rot']);

    // Moving rotated element so its left AABB edge (60) nears anchor.x (200) -> snaps (197 -> 200)
    const gMove = tool.onPointerDown(createScenePointerEvent({ point: { x: 80, y: 220 } }), ctx);
    gMove?.move(createScenePointerEvent({ point: { x: 217, y: 220 } }));
    expect(ctx.getSnapGuides().some(g => g.axis === 'x' && g.position === 200)).toBe(true);
    gMove?.up(createScenePointerEvent({ point: { x: 217, y: 220 } }));
    expect(ctx.getElement('rot')?.x).toBeCloseTo(180, 2);
  });
});
