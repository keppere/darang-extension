import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type RectangleElement } from '@ext/whiteboard/shared/format';
import {
  createKeyInput,
  createMockEditorContext,
  createMockMeasureEnv,
  createScenePointerEvent
} from './testContext';

describe('createMockMeasureEnv', () => {
  it('measures auto-width and wrapped text deterministically', () => {
    const env = createMockMeasureEnv();
    const unwrapped = env.measureText({
      text: 'Hello\nWorld!',
      font: 'normal',
      fontSize: 10,
      lineHeight: 1.5
    });
    expect(unwrapped.lines).toHaveLength(2);
    expect(unwrapped.height).toBe(30);
    expect(unwrapped.width).toBe(36);

    const wrapped = env.measureText({
      text: 'ABCDEFGHIJ',
      font: 'hand',
      fontSize: 10,
      lineHeight: 1.2,
      maxWidth: 25
    });
    expect(wrapped.lines.map(l => l.text)).toEqual(['ABCD', 'EFGH', 'IJ']);
    expect(wrapped.height).toBeCloseTo(36, 6);
  });
});

describe('createMockEditorContext', () => {
  it('converts between screen and scene coordinates with scroll and zoom', () => {
    const ctx = createMockEditorContext({
      viewport: { scrollX: 50, scrollY: -20, zoom: 2 }
    });
    const screenPt = ctx.sceneToScreen({ x: 100, y: 80 });
    expect(screenPt).toEqual({ x: 300, y: 120 });
    expect(ctx.screenToScene(screenPt)).toEqual({ x: 100, y: 80 });
  });

  it('tracks commits, undo/redo, selection and overlay state', () => {
    const ctx = createMockEditorContext();
    const rect: RectangleElement = {
      id: ctx.nextId(),
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      angle: 0,
      seed: ctx.nextSeed(),
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };

    expect(ctx.canUndo()).toBe(false);
    ctx.commit(scene => ({ ...scene, elements: [...scene.elements, rect] }));
    expect(ctx.getCommitCount()).toBe(1);
    expect(ctx.getElements()).toEqual([rect]);
    expect(ctx.canUndo()).toBe(true);

    ctx.undo();
    expect(ctx.getElements()).toEqual([]);
    expect(ctx.canRedo()).toBe(true);

    ctx.redo();
    expect(ctx.getElements()).toEqual([rect]);

    ctx.setSelection([rect.id]);
    expect(ctx.getSelectedElements()).toEqual([rect]);
    ctx.setMarquee({ x: 0, y: 0, width: 10, height: 10 });
    expect(ctx.getMarquee()).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  it('builds pointer and key test events', () => {
    const ptr = createScenePointerEvent({ point: { x: 12, y: 34 }, modifiers: { shift: true } });
    expect(ptr.point).toEqual({ x: 12, y: 34 });
    expect(ptr.modifiers.shift).toBe(true);
    expect(ptr.modifiers.ctrl).toBe(false);

    const key = createKeyInput({ key: 'v', modifiers: { meta: true } });
    expect(key.key).toBe('v');
    expect(key.code).toBe('KeyV');
    expect(key.modifiers.meta).toBe(true);
  });
});
