import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type LineElement
} from '@ext/whiteboard/shared/format';
import {
  arrowElement,
  lineElement,
  rectangleElement,
  registerBuiltInElements
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  createKeyInput,
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createLinearTool } from './createLinearTool';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

const registry = makeRegistry();

function clickPoint(
  tool: ReturnType<typeof createLinearTool>,
  ctx: ReturnType<typeof createMockEditorContext>,
  x: number,
  y: number,
  modifiers: Partial<{ shift: boolean; ctrl: boolean; meta: boolean; alt: boolean }> = {}
) {
  const down = createScenePointerEvent({ point: { x, y }, modifiers });
  const g = tool.onPointerDown(down, ctx);
  g?.up(createScenePointerEvent({ point: { x, y }, modifiers }));
}

describeToolContract(
  createLinearTool({
    id: 'line',
    label: 'Line',
    shortcuts: ['l'],
    elementType: 'line',
    elements: registry
  }),
  { expectGestureOnPointerDown: true }
);

describeToolContract(
  createLinearTool({
    id: 'arrow',
    label: 'Arrow',
    shortcuts: ['a'],
    elementType: 'arrow',
    elements: registry
  }),
  { expectGestureOnPointerDown: true }
);

describe('createLinearTool (line & arrow)', () => {
  it('draws line with Shift 15-degree snap, respects tool lock, and starts placing on tiny clicks', () => {
    const lineTool = createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements: registry
    });
    const ctx = createMockEditorContext({ activeToolId: 'line' });
    ctx.getElementDefinition = type => registry.get(type);

    const g1 = lineTool.onPointerDown(createScenePointerEvent({ point: { x: 100, y: 100 } }), ctx);
    g1?.move(createScenePointerEvent({ point: { x: 150, y: 105 }, modifiers: { shift: true } }));
    expect(ctx.getPreviewElements()).toHaveLength(1);
    const preview = ctx.getPreviewElements()[0];
    if (preview && 'points' in preview) {
      // Nearly horizontal -> snapped to 0 degrees
      expect(preview.points[1][1]).toBeCloseTo(0, 5);
    }

    g1?.up(createScenePointerEvent({ point: { x: 150, y: 105 }, modifiers: { shift: true } }));
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getElements()[0].type).toBe('line');
    expect(ctx.getActiveToolId()).toBe('select');

    // Tiny click starts multi-point placement rather than committing immediately
    ctx.setActiveTool('line');
    clickPoint(lineTool, ctx, 10, 10);
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.isPlacingLinear()).toBe(true);
    lineTool.onCancel?.(ctx);
    expect(ctx.isPlacingLinear()).toBe(false);

    // Tool lock keeps line tool active on drag creation
    ctx.setToolLocked(true);
    const g2 = lineTool.onPointerDown(createScenePointerEvent({ point: { x: 0, y: 0 } }), ctx);
    g2?.move(createScenePointerEvent({ point: { x: 40, y: 30 } }));
    g2?.up(createScenePointerEvent({ point: { x: 40, y: 30 } }));
    expect(ctx.getCommitCount()).toBe(2);
    expect(ctx.getActiveToolId()).toBe('line');
  });

  it('binds arrow endpoints on creation with target highlight, and Ctrl/Cmd disables binding', () => {
    const arrowTool = createLinearTool({
      id: 'arrow',
      label: 'Arrow',
      shortcuts: ['a'],
      elementType: 'arrow',
      elements: registry
    });
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 100, y: 100, width: 80, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 300, y: 100, width: 80, height: 60 });

    const ctx = createMockEditorContext({
      activeToolId: 'arrow',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    // Hover highlights bindable shape, Ctrl suppresses it
    arrowTool.onPointerMove?.(createScenePointerEvent({ point: { x: 178, y: 130 } }), ctx);
    expect(ctx.getBindingHighlight()?.elementId).toBe('r1');
    arrowTool.onPointerMove?.(
      createScenePointerEvent({ point: { x: 178, y: 130 }, modifiers: { ctrl: true } }),
      ctx
    );
    expect(ctx.getBindingHighlight()).toBeUndefined();

    // Drag arrow from r1 right edge to r2 left edge
    const g = arrowTool.onPointerDown(createScenePointerEvent({ point: { x: 178, y: 130 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 302, y: 130 } }));
    expect(ctx.getBindingHighlight()?.elementId).toBe('r2');

    // Holding Ctrl mid-drag disables end binding and highlight
    g?.modifiersChanged({ shift: false, ctrl: true, meta: false, alt: false });
    expect(ctx.getBindingHighlight()).toBeUndefined();

    // Releasing Ctrl restores binding highlight and commits bound arrow
    g?.modifiersChanged({ shift: false, ctrl: false, meta: false, alt: false });
    expect(ctx.getBindingHighlight()?.elementId).toBe('r2');
    g?.up(createScenePointerEvent({ point: { x: 302, y: 130 } }));

    expect(ctx.getCommitCount()).toBe(1);
    const created = ctx.getElements()[2] as ArrowElement;
    expect(created.type).toBe('arrow');
    expect(created.startBinding?.elementId).toBe('r1');
    expect(created.endBinding?.elementId).toBe('r2');
    expect(ctx.getBindingHighlight()).toBeUndefined();

    // Ctrl at start + end creates an unbound arrow
    const gUnbound = arrowTool.onPointerDown(
      createScenePointerEvent({ point: { x: 140, y: 130 }, modifiers: { ctrl: true } }),
      ctx
    );
    gUnbound?.move(
      createScenePointerEvent({ point: { x: 340, y: 130 }, modifiers: { ctrl: true } })
    );
    gUnbound?.up(createScenePointerEvent({ point: { x: 340, y: 130 }, modifiers: { ctrl: true } }));
    const unbound = ctx.getElements()[3] as ArrowElement;
    expect(unbound.startBinding).toBeUndefined();
    expect(unbound.endBinding).toBeUndefined();
  });

  it('snaps line endpoint to visible element edges and disables snapping with Ctrl/Cmd', () => {
    const lineTool = createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements: registry
    });
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 200, y: 100, width: 80, height: 60 });
    const ctx = createMockEditorContext({
      activeToolId: 'line',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    const g = lineTool.onPointerDown(createScenePointerEvent({ point: { x: 50, y: 100 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 197, y: 150 } }));
    expect(ctx.getSnapGuides().some(guide => guide.axis === 'x' && guide.position === 200)).toBe(
      true
    );

    g?.modifiersChanged({ shift: false, ctrl: true, meta: false, alt: false });
    expect(ctx.getSnapGuides()).toEqual([]);

    g?.up(createScenePointerEvent({ point: { x: 197, y: 150 }, modifiers: { ctrl: true } }));
    const created = ctx.getElements()[1];
    expect(created.width).toBeCloseTo(147, 2);
  });

  it('applies extraStyle arrowheads and keeps Shift preview/commit binding consistent', () => {
    const arrowTool = createLinearTool({
      id: 'arrow',
      label: 'Arrow',
      shortcuts: ['a'],
      elementType: 'arrow',
      elements: registry
    });
    const targetBox = rectangleElement.createDefault({
      id: 'box-end',
      x: 190,
      y: 80,
      width: 80,
      height: 40
    });
    const ctx = createMockEditorContext({
      activeToolId: 'arrow',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [targetBox]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);
    ctx.getExtraStyle = () => ({
      font: 'hand',
      fontSize: 20,
      align: 'center',
      verticalAlign: 'middle',
      startHead: 'arrow',
      endHead: 'none'
    });

    const g = arrowTool.onPointerDown(createScenePointerEvent({ point: { x: 40, y: 100 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 200, y: 100 }, modifiers: { shift: true } }));
    expect(ctx.getBindingHighlight()).toBeUndefined();
    const preview = ctx.getPreviewElements()[0] as ArrowElement;
    expect(preview.endBinding).toBeUndefined();
    expect(preview.startHead).toBe('arrow');
    expect(preview.endHead).toBe('none');

    g?.up(createScenePointerEvent({ point: { x: 200, y: 100 }, modifiers: { shift: true } }));
    const created = ctx.getElements()[1] as ArrowElement;
    expect(created.endBinding).toBeUndefined();
    expect(created.startHead).toBe('arrow');
    expect(created.endHead).toBe('none');
    expect(created.pathType).toBe('curved');
  });

  it('applies extraStyle.pathType default to both preview and committed line and arrow', () => {
    const lineTool = createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements: registry
    });
    const ctx = createMockEditorContext({ activeToolId: 'line' });
    ctx.getElementDefinition = type => registry.get(type);
    ctx.getExtraStyle = () => ({
      font: 'hand',
      fontSize: 20,
      align: 'center',
      verticalAlign: 'middle',
      pathType: 'elbow',
      startHead: 'none',
      endHead: 'arrow'
    });

    const g = lineTool.onPointerDown(createScenePointerEvent({ point: { x: 10, y: 10 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 110, y: 70 } }));
    expect(ctx.getPreviewElements()[0]).toMatchObject({ type: 'line', pathType: 'elbow' });
    g?.up(createScenePointerEvent({ point: { x: 110, y: 70 } }));
    expect(ctx.getElements()[0]).toMatchObject({ type: 'line', pathType: 'elbow' });
  });

  it('places multi-point lines by clicking, previews with snap/Shift, and finishes on click near last point or Enter', () => {
    const lineTool = createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements: registry
    });
    const snapBox = rectangleElement.createDefault({
      id: 'snap-box',
      x: 200,
      y: 100,
      width: 60,
      height: 60
    });
    const ctx = createMockEditorContext({
      activeToolId: 'line',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [snapBox]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);
    ctx.getExtraStyle = () => ({
      font: 'hand',
      fontSize: 20,
      align: 'center',
      verticalAlign: 'middle',
      pathType: 'sharp',
      startHead: 'none',
      endHead: 'arrow'
    });

    // Click 1 starts placing
    clickPoint(lineTool, ctx, 50, 50);
    expect(ctx.isPlacingLinear()).toBe(true);
    expect(ctx.getPreviewElements()).toHaveLength(1);

    // Hover shows rubber-band preview with snap guide to x=200
    lineTool.onPointerMove?.(createScenePointerEvent({ point: { x: 198, y: 80 } }), ctx);
    expect(ctx.getSnapGuides().some(g => g.axis === 'x' && g.position === 200)).toBe(true);
    const hoverPreview = ctx.getPreviewElements()[0] as LineElement;
    expect(hoverPreview.pathType).toBe('sharp');
    expect(hoverPreview.points).toEqual([
      [0, 0],
      [150, 30]
    ]);

    // Holding Shift while hovering snaps 15 deg relative to last placed point and clears snap guides
    lineTool.onModifiersChanged?.({ shift: true, ctrl: false, meta: false, alt: false }, ctx);
    expect(ctx.getSnapGuides()).toEqual([]);

    // Click 2 adds point at (150, 50)
    clickPoint(lineTool, ctx, 150, 50);
    // Press-and-drag while placing places point where released
    const dragStep = lineTool.onPointerDown(
      createScenePointerEvent({ point: { x: 180, y: 120 } }),
      ctx
    );
    dragStep?.move(createScenePointerEvent({ point: { x: 240, y: 180 } }));
    dragStep?.up(createScenePointerEvent({ point: { x: 240, y: 180 } }));
    expect(ctx.isPlacingLinear()).toBe(true);
    expect(ctx.getCommitCount()).toBe(0);

    // Click within 4 screen px of last placed point finishes (even with slight jitter)
    const gFinish = lineTool.onPointerDown(
      createScenePointerEvent({ point: { x: 242, y: 182 } }),
      ctx
    );
    gFinish?.up(createScenePointerEvent({ point: { x: 242, y: 182 } }));

    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getActiveToolId()).toBe('select');
    const created = ctx.getElements()[1] as LineElement;
    expect(ctx.getSelection()).toEqual([created.id]);
    expect(created.points).toEqual([
      [0, 0],
      [100, 0],
      [190, 130]
    ]);

    // Enter finishes with placed points ONLY (rubber-band hover point is excluded)
    ctx.setActiveTool('line');
    clickPoint(lineTool, ctx, 10, 10);
    clickPoint(lineTool, ctx, 90, 10);
    lineTool.onPointerMove?.(createScenePointerEvent({ point: { x: 400, y: 400 } }), ctx);
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Enter', code: 'Enter' }), ctx)).toBe(true);
    expect(ctx.getCommitCount()).toBe(2);
    const second = ctx.getElements()[2] as LineElement;
    expect(second.points).toEqual([
      [0, 0],
      [80, 0]
    ]);
  });

  it('handles Escape, Backspace, Delete, Ctrl/Cmd+Z, tool switch, read-only cancel, and < 2 distinct points', () => {
    const lineTool = createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements: registry
    });
    const ctx = createMockEditorContext({ activeToolId: 'line' });
    ctx.getElementDefinition = type => registry.get(type);

    // Not placing: Backspace/Delete/Escape return false so global actions handle them
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Backspace', code: 'Backspace' }), ctx)).toBe(
      false
    );
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(
      false
    );

    // Backspace, Delete, Cmd+Z pop points and removing first cancels
    clickPoint(lineTool, ctx, 10, 10);
    clickPoint(lineTool, ctx, 60, 10);
    clickPoint(lineTool, ctx, 60, 80);
    clickPoint(lineTool, ctx, 120, 80);
    lineTool.onPointerMove?.(createScenePointerEvent({ point: { x: 200, y: 200 } }), ctx);

    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Backspace', code: 'Backspace' }), ctx)).toBe(
      true
    );
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Delete', code: 'Delete' }), ctx)).toBe(true);
    expect(
      lineTool.onKeyDown?.(
        createKeyInput({ key: 'z', code: 'KeyZ', modifiers: { meta: true } }),
        ctx
      )
    ).toBe(true);
    expect(ctx.isPlacingLinear()).toBe(true);
    expect(
      lineTool.onKeyDown?.(
        createKeyInput({ key: 'z', code: 'KeyZ', modifiers: { ctrl: true } }),
        ctx
      )
    ).toBe(true);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getPreviewElements()).toEqual([]);
    expect(ctx.getCommitCount()).toBe(0);

    // Escape cancels the whole multi-point line
    clickPoint(lineTool, ctx, 10, 10);
    clickPoint(lineTool, ctx, 60, 10);
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Escape', code: 'Escape' }), ctx)).toBe(true);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(0);

    // Fewer than two distinct points creates nothing (double-click on first point, or Enter on 1 point)
    clickPoint(lineTool, ctx, 20, 20);
    clickPoint(lineTool, ctx, 20, 20);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(0);

    clickPoint(lineTool, ctx, 20, 20);
    expect(lineTool.onKeyDown?.(createKeyInput({ key: 'Enter', code: 'Enter' }), ctx)).toBe(true);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(0);

    // Switching tool (onDeactivate) finishes placed points without switching back to select
    clickPoint(lineTool, ctx, 10, 20);
    clickPoint(lineTool, ctx, 90, 20);
    lineTool.onDeactivate?.(ctx);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(1);

    // onCancel discards placed points without committing
    clickPoint(lineTool, ctx, 10, 20);
    clickPoint(lineTool, ctx, 90, 20);
    lineTool.onCancel?.(ctx);
    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(1);
  });

  it('binds multi-point arrows at start and end only, treats intermediate shape clicks as waypoints, and tracks pan/zoom', () => {
    const arrowTool = createLinearTool({
      id: 'arrow',
      label: 'Arrow',
      shortcuts: ['a'],
      elementType: 'arrow',
      elements: registry
    });
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 100, y: 100, width: 80, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 250, y: 200, width: 80, height: 60 });
    const r3 = rectangleElement.createDefault({ id: 'r3', x: 400, y: 100, width: 80, height: 60 });

    const ctx = createMockEditorContext({
      activeToolId: 'arrow',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2, r3]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    // First click on r1 binds start
    clickPoint(arrowTool, ctx, 178, 130);
    // Hovering r2 shows binding highlight
    arrowTool.onPointerMove?.(createScenePointerEvent({ point: { x: 290, y: 230 } }), ctx);
    expect(ctx.getBindingHighlight()?.elementId).toBe('r2');

    // Clicking on r2 while placing is just another point (does not finish!)
    clickPoint(arrowTool, ctx, 290, 230);
    expect(ctx.isPlacingLinear()).toBe(true);
    expect(ctx.getCommitCount()).toBe(0);

    // Pan & zoom between clicks keep placed points and use screen-space 4px finish threshold
    ctx.setViewport({ scrollX: -50, scrollY: -20, zoom: 2 });
    const p3Screen = ctx.sceneToScreen({ x: 402, y: 130 });
    const p3Down = createScenePointerEvent({ point: { x: 402, y: 130 }, screenPoint: p3Screen });
    arrowTool.onPointerDown(p3Down, ctx)?.up(p3Down);
    expect(ctx.isPlacingLinear()).toBe(true);

    // Double-click (within 4 screen px of p3) finishes and binds end to r3
    const p3FinishScreen = { x: p3Screen.x + 2, y: p3Screen.y + 1 };
    const p3Finish = createScenePointerEvent({
      point: ctx.screenToScene(p3FinishScreen),
      screenPoint: p3FinishScreen
    });
    arrowTool.onPointerDown(p3Finish, ctx)?.up(p3Finish);

    expect(ctx.isPlacingLinear()).toBe(false);
    expect(ctx.getCommitCount()).toBe(1);
    const arrow = ctx.getElements()[3] as ArrowElement;
    expect(arrow.points).toHaveLength(3);
    expect(arrow.startBinding?.elementId).toBe('r1');
    expect(arrow.endBinding?.elementId).toBe('r3');
  });

  it('keeps arrowElement and lineElement registered references clean', () => {
    expect(registry.get('arrow')).toBe(arrowElement);
    expect(registry.get('line')).toBe(lineElement);
  });
});
