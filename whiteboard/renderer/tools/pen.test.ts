import { describe, expect, it } from 'vitest';
import type { DrawElement } from '@ext/whiteboard/shared/format';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { describeToolContract } from './contractTest';
import { createPenTool } from './pen';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

const registry = makeRegistry();

describeToolContract(createPenTool({ elements: registry }), {
  expectGestureOnPointerDown: true
});

describe('createPenTool', () => {
  it('draws a freehand stroke, simplifies collinear points on commit, and respects tool lock', () => {
    const pen = createPenTool({ elements: registry });
    const ctx = createMockEditorContext({ activeToolId: 'pen' });
    ctx.getElementDefinition = type => registry.get(type);

    const g = pen.onPointerDown(createScenePointerEvent({ point: { x: 10, y: 20 } }), ctx);
    for (let x = 20; x <= 100; x += 10) {
      g?.move(createScenePointerEvent({ point: { x, y: 20 } }));
    }
    expect(ctx.getPreviewElements()).toHaveLength(1);
    expect((ctx.getPreviewElements()[0] as DrawElement).points.length).toBeGreaterThan(2);

    g?.up(createScenePointerEvent({ point: { x: 100, y: 20 } }));
    expect(ctx.getPreviewElements()).toEqual([]);
    expect(ctx.getCommitCount()).toBe(1);

    const committed = ctx.getElements()[0] as DrawElement;
    expect(committed.type).toBe('draw');
    // Collinear intermediate points are simplified down to endpoints
    expect(committed.points).toEqual([
      [0, 0],
      [90, 0]
    ]);
    expect(ctx.getActiveToolId()).toBe('select');
    expect(ctx.getSelection()).toEqual([committed.id]);

    // Tool lock keeps pen active
    ctx.setActiveTool('pen');
    ctx.setToolLocked(true);
    const g2 = pen.onPointerDown(createScenePointerEvent({ point: { x: 0, y: 0 } }), ctx);
    g2?.move(createScenePointerEvent({ point: { x: 10, y: 15 } }));
    g2?.up(createScenePointerEvent({ point: { x: 10, y: 15 } }));
    expect(ctx.getActiveToolId()).toBe('pen');
    expect(ctx.getCommitCount()).toBe(2);
  });
});
