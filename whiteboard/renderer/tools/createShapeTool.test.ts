import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  type EllipseElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { parseEllipseElement, parseRectangleElement } from '@ext/whiteboard/shared/parse';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { WHITEBOARD_FORMAT_VERSION, WHITEBOARD_SCENE_TYPE } from '@ext/whiteboard/shared/format';
import { diamondElement } from '@ext/whiteboard/renderer/elements/index';
import { describeToolContract } from './contractTest';
import { createDragCreateTool } from './createShapeTool';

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
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

const fakeEllipseDef: ElementDefinition<EllipseElement> = {
  type: 'ellipse',
  capabilities: { styles: ['stroke', 'fill'], bindable: true, labelable: true, handles: 'box' },
  createDefault: input => ({
    ...fakeRectDef.createDefault(input),
    type: 'ellipse'
  }),
  parse: parseEllipseElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

function makeRegistry() {
  const reg = createElementRegistry();
  reg.register(fakeRectDef);
  reg.register(fakeEllipseDef);
  return reg;
}

const registry = makeRegistry();

describeToolContract(
  createDragCreateTool({
    id: 'rectangle',
    label: 'Rectangle',
    shortcuts: ['r'],
    elementType: 'rectangle',
    elements: registry
  }),
  { expectGestureOnPointerDown: true }
);

describeToolContract(
  createDragCreateTool({
    id: 'ellipse',
    label: 'Ellipse',
    shortcuts: ['o'],
    elementType: 'ellipse',
    elements: registry
  }),
  { expectGestureOnPointerDown: true }
);

describe('createDragCreateTool', () => {
  it('draws, supports Shift square/circle, switches back to select unless tool-locked (Q)', () => {
    const rectTool = createDragCreateTool({
      id: 'rectangle',
      label: 'Rectangle',
      shortcuts: ['r'],
      elementType: 'rectangle',
      elements: registry
    });
    const ctx = createMockEditorContext({ activeToolId: 'rectangle' });

    // Drag with Shift creates a square and returns to select
    const g1 = rectTool.onPointerDown(createScenePointerEvent({ point: { x: 100, y: 100 } }), ctx);
    g1?.move(createScenePointerEvent({ point: { x: 60, y: 80 }, modifiers: { shift: true } }));
    expect(ctx.getPreviewElements()).toHaveLength(1);
    expect(ctx.getPreviewElements()[0]).toMatchObject({ x: 60, y: 60, width: 40, height: 40 });

    g1?.up(createScenePointerEvent({ point: { x: 60, y: 80 }, modifiers: { shift: true } }));
    expect(ctx.getPreviewElements()).toEqual([]);
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getElements()[0]).toMatchObject({
      type: 'rectangle',
      x: 60,
      y: 60,
      width: 40,
      height: 40
    });
    expect(ctx.getActiveToolId()).toBe('select');
    expect(ctx.getSelection()).toEqual([ctx.getElements()[0].id]);

    // Tool lock keeps tool active after drawing
    ctx.setActiveTool('rectangle');
    ctx.setToolLocked(true);
    const g2 = rectTool.onPointerDown(createScenePointerEvent({ point: { x: 0, y: 0 } }), ctx);
    g2?.move(createScenePointerEvent({ point: { x: 30, y: 20 } }));
    g2?.up(createScenePointerEvent({ point: { x: 30, y: 20 } }));
    expect(ctx.getCommitCount()).toBe(2);
    expect(ctx.getActiveToolId()).toBe('rectangle');

    // Tiny accidental click does not commit a 0x0 element
    const gTiny = rectTool.onPointerDown(createScenePointerEvent({ point: { x: 10, y: 10 } }), ctx);
    gTiny?.up(createScenePointerEvent({ point: { x: 10, y: 10 } }));
    expect(ctx.getCommitCount()).toBe(2);
  });

  it('creates diamond, snaps edges during creation, and disables snapping with Ctrl/Cmd', () => {
    const elements = makeRegistry();
    elements.register(diamondElement);
    const dTool = createDragCreateTool({
      id: 'diamond',
      label: 'Diamond',
      shortcuts: ['d'],
      elementType: 'diamond',
      elements
    });

    const anchorRect = fakeRectDef.createDefault({
      id: 'r1',
      x: 200,
      y: 50,
      width: 80,
      height: 100
    });
    const ctx = createMockEditorContext({
      activeToolId: 'diamond',
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [anchorRect]
      }
    });
    ctx.getElementDefinition = type => elements.get(type);

    const g = dTool.onPointerDown(createScenePointerEvent({ point: { x: 100, y: 50 } }), ctx);
    g?.move(createScenePointerEvent({ point: { x: 196, y: 147 } }));
    expect(ctx.getSnapGuides().some(guide => guide.axis === 'x' && guide.position === 200)).toBe(
      true
    );
    expect(ctx.getPreviewElements()[0]).toMatchObject({ type: 'diamond', width: 100, height: 100 });

    // Ctrl disables snapping during creation
    g?.modifiersChanged({ shift: false, ctrl: true, meta: false, alt: false });
    expect(ctx.getSnapGuides()).toEqual([]);
    expect(ctx.getPreviewElements()[0]).toMatchObject({ width: 96, height: 97 });

    // Release without Ctrl snaps back and commits
    g?.modifiersChanged({ shift: false, ctrl: false, meta: false, alt: false });
    g?.up(createScenePointerEvent({ point: { x: 196, y: 147 } }));
    expect(ctx.getSnapGuides()).toEqual([]);
    expect(ctx.getElements()[1]).toMatchObject({
      type: 'diamond',
      x: 100,
      y: 50,
      width: 100,
      height: 100
    });
  });
});
