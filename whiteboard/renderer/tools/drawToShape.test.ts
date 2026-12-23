import { describe, expect, it } from 'vitest';
import type { ArrowElement, DrawElement, LineElement } from '@ext/whiteboard/shared/format';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createDrawToShapeTool } from './drawToShape';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

const registry = makeRegistry();

describeToolContract(createDrawToShapeTool({ elements: registry }), {
  expectGestureOnPointerDown: true
});

describe('createDrawToShapeTool', () => {
  it('previews raw draw stroke, converts closed shapes with current style, stays sticky and leaves selection empty', () => {
    const tool = createDrawToShapeTool({ elements: registry });
    const ctx = createMockEditorContext({
      activeToolId: 'draw-to-shape',
      style: { stroke: 'blue', fill: 'yellow', fillStyle: 'solid', roughness: 0 }
    });
    ctx.getElementDefinition = type => registry.get(type);

    const rectPath = [
      { x: 20, y: 20 },
      { x: 70, y: 20 },
      { x: 120, y: 20 },
      { x: 120, y: 60 },
      { x: 120, y: 100 },
      { x: 70, y: 100 },
      { x: 20, y: 100 },
      { x: 20, y: 60 },
      { x: 20, y: 20 }
    ];

    const g = tool.onPointerDown(createScenePointerEvent({ point: rectPath[0] }), ctx);
    for (let i = 1; i < rectPath.length - 1; i += 1) {
      g?.move(createScenePointerEvent({ point: rectPath[i] }));
    }

    // Raw stroke is previewed as a draw element during the gesture.
    expect(ctx.getPreviewElements()).toHaveLength(1);
    expect(ctx.getPreviewElements()[0].type).toBe('draw');

    g?.up(createScenePointerEvent({ point: rectPath[rectPath.length - 1] }));
    expect(ctx.getPreviewElements()).toEqual([]);
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getActiveToolId()).toBe('draw-to-shape');
    expect(ctx.getSelection()).toEqual([]);

    const committed = ctx.getElements()[0];
    expect(committed.type).toBe('rectangle');
    expect(committed.style).toMatchObject({ stroke: 'blue', fill: 'yellow', roughness: 0 });
  });

  it('recognises triangle, curved line, and arrow with binding (skipped when Ctrl/Cmd held)', () => {
    const tool = createDrawToShapeTool({ elements: registry });
    const ctx = createMockEditorContext({ activeToolId: 'draw-to-shape' });
    ctx.getElementDefinition = type => registry.get(type);
    ctx.getExtraStyle = () => ({
      font: 'normal',
      fontSize: 16,
      align: 'center',
      verticalAlign: 'middle',
      startHead: 'arrow',
      endHead: 'arrow'
    });

    // Draw a triangle first so later arrow can bind to it.
    const triPts = [
      { x: 300, y: 100 },
      { x: 325, y: 140 },
      { x: 350, y: 180 },
      { x: 300, y: 180 },
      { x: 250, y: 180 },
      { x: 275, y: 140 },
      { x: 300, y: 100 }
    ];
    const gTri = tool.onPointerDown(createScenePointerEvent({ point: triPts[0] }), ctx);
    for (const pt of triPts.slice(1, -1)) gTri?.move(createScenePointerEvent({ point: pt }));
    gTri?.up(createScenePointerEvent({ point: triPts[triPts.length - 1] }));
    expect(ctx.getElements()[0].type).toBe('triangle');

    const triId = ctx.getElements()[0].id;

    // Draw a smooth arc -> curved line
    const arcPts = Array.from({ length: 24 }, (_, i) => {
      const t = i / 23;
      return { x: 40 + t * 160, y: 260 - Math.sin(t * Math.PI) * 50 };
    });
    const gArc = tool.onPointerDown(createScenePointerEvent({ point: arcPts[0] }), ctx);
    for (const pt of arcPts.slice(1, -1)) gArc?.move(createScenePointerEvent({ point: pt }));
    gArc?.up(createScenePointerEvent({ point: arcPts[arcPts.length - 1] }));
    const curved = ctx.getElements()[1] as LineElement;
    expect(curved.type).toBe('line');
    expect(curved.pathType).toBe('curved');
    expect(curved.points).toHaveLength(3);

    // Draw an arrow ending near the triangle -> binds endBinding and inherits current heads
    const arrowPts = [
      { x: 100, y: 140 },
      { x: 180, y: 140 },
      { x: 270, y: 140 },
      { x: 255, y: 132 },
      { x: 270, y: 140 },
      { x: 255, y: 148 }
    ];
    const gArrow = tool.onPointerDown(createScenePointerEvent({ point: arrowPts[0] }), ctx);
    for (const pt of arrowPts.slice(1, -1)) gArrow?.move(createScenePointerEvent({ point: pt }));
    gArrow?.up(createScenePointerEvent({ point: arrowPts[arrowPts.length - 1] }));
    const boundArrow = ctx.getElements()[2] as ArrowElement;
    expect(boundArrow.type).toBe('arrow');
    expect(boundArrow.startHead).toBe('arrow');
    expect(boundArrow.endHead).toBe('arrow');
    expect(boundArrow.endBinding?.elementId).toBe(triId);

    // Same arrow with Ctrl held does not bind
    const gArrowNoBind = tool.onPointerDown(createScenePointerEvent({ point: arrowPts[0] }), ctx);
    for (const pt of arrowPts.slice(1, -1))
      gArrowNoBind?.move(createScenePointerEvent({ point: pt }));
    gArrowNoBind?.up(
      createScenePointerEvent({
        point: arrowPts[arrowPts.length - 1],
        modifiers: { ctrl: true }
      })
    );
    const unboundArrow = ctx.getElements()[3] as ArrowElement;
    expect(unboundArrow.type).toBe('arrow');
    expect(unboundArrow.endBinding).toBeUndefined();
  });

  it('keeps unrecognised strokes as draw elements, ignores plain clicks, and leaves nothing on cancel', () => {
    const tool = createDrawToShapeTool({ elements: registry });
    const ctx = createMockEditorContext({ activeToolId: 'draw-to-shape' });
    ctx.getElementDefinition = type => registry.get(type);

    // Plain click creates nothing
    const gClick = tool.onPointerDown(createScenePointerEvent({ point: { x: 50, y: 50 } }), ctx);
    gClick?.up(createScenePointerEvent({ point: { x: 50, y: 50 } }));
    expect(ctx.getCommitCount()).toBe(0);
    expect(ctx.getElements()).toEqual([]);

    // Cancel clears preview and commits nothing
    const gCancel = tool.onPointerDown(createScenePointerEvent({ point: { x: 50, y: 50 } }), ctx);
    gCancel?.move(createScenePointerEvent({ point: { x: 140, y: 120 } }));
    expect(ctx.getPreviewElements()).toHaveLength(1);
    gCancel?.cancel();
    expect(ctx.getPreviewElements()).toEqual([]);
    expect(ctx.getCommitCount()).toBe(0);

    // S-curve falls back to draw element
    const sCurve = Array.from({ length: 30 }, (_, i) => {
      const t = i / 29;
      return { x: 40 + t * 180, y: 120 + Math.sin(t * Math.PI * 2) * 40 };
    });
    const gS = tool.onPointerDown(createScenePointerEvent({ point: sCurve[0] }), ctx);
    for (const pt of sCurve.slice(1, -1)) gS?.move(createScenePointerEvent({ point: pt }));
    gS?.up(createScenePointerEvent({ point: sCurve[sCurve.length - 1] }));
    expect(ctx.getCommitCount()).toBe(1);
    const draw = ctx.getElements()[0] as DrawElement;
    expect(draw.type).toBe('draw');
    expect(ctx.getActiveToolId()).toBe('draw-to-shape');
  });
});
