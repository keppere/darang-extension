import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type RectangleElement } from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { createSessionStub } from './testHelpers';

function makeFakeRectDef() {
  return {
    type: 'rectangle' as const,
    capabilities: {
      styles: ['stroke', 'fill'] as const,
      bindable: true,
      labelable: true,
      handles: 'box' as const
    },
    createDefault: (input: { id: string; x: number; y: number; width?: number; height?: number }) =>
      ({
        id: input.id,
        type: 'rectangle',
        x: input.x,
        y: input.y,
        width: input.width ?? 100,
        height: input.height ?? 60,
        angle: 0,
        seed: 1,
        groupIds: [],
        style: DEFAULT_ELEMENT_STYLE
      }) satisfies RectangleElement,
    parse: parseRectangleElement,
    bounds: (el: RectangleElement) => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
    hitTest: () => false,
    resize: (el: RectangleElement) => el,
    draw: () => []
  };
}

describe('createWhiteboardEditorContext', () => {
  it('prunes deleted selection ids on undo/redo and enforces view mode', () => {
    const rectDef = makeFakeRectDef();
    const { ctx, session } = createSessionStub({ elements: [rectDef], mode: 'edit' });

    const el = rectDef.createDefault({ id: 'r1', x: 10, y: 20 });
    ctx.commit(s => ({ ...s, elements: [...s.elements, el] }));
    ctx.setSelection(['r1']);
    expect(ctx.getSelectedElements()).toHaveLength(1);

    ctx.undo();
    expect(ctx.getElements()).toEqual([]);
    expect(ctx.getSelection()).toEqual([]);

    ctx.redo();
    expect(ctx.getElements()).toHaveLength(1);

    const view = createSessionStub({ elements: [rectDef], mode: 'view', allowNavigation: false });
    view.ctx.commit(s => ({ ...s, elements: [el] }));
    expect(view.session.getElements()).toEqual([]);
    view.ctx.setViewport({ scrollX: 100, scrollY: 100, zoom: 2 });
    expect(view.session.getViewport()).toEqual({ scrollX: 0, scrollY: 0, zoom: 1 });
    expect(session.getElements()).toHaveLength(1);
  });

  it('clears stale editingTextId and editingGroupId when elements are removed on undo or commit', () => {
    const rectDef = makeFakeRectDef();
    const { ctx, interactionStore } = createSessionStub({ elements: [rectDef], mode: 'edit' });

    const r1 = { ...rectDef.createDefault({ id: 'r1', x: 10, y: 20 }), groupIds: ['g1'] };
    ctx.commit(s => ({ ...s, elements: [r1] }));
    ctx.setSelection(['r1']);
    interactionStore.getState().setEditingGroupId('g1');
    interactionStore.getState().setEditingTextId('r1');

    ctx.undo();
    expect(ctx.getSelection()).toEqual([]);
    expect(interactionStore.getState().editingGroupId).toBeUndefined();
    expect(interactionStore.getState().editingTextId).toBeUndefined();

    // Commit removal also clears editingGroupId when no remaining element retains that group
    ctx.redo();
    interactionStore.getState().setEditingGroupId('g1');
    interactionStore.getState().setEditingTextId('r1');
    ctx.commit(s => ({ ...s, elements: [] }));
    expect(interactionStore.getState().editingGroupId).toBeUndefined();
    expect(interactionStore.getState().editingTextId).toBeUndefined();
  });
});
