import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import {
  arrowElement,
  diamondElement,
  ellipseElement,
  rectangleElement,
  registerBuiltInElements,
  textElement,
  triangleElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { boundsCenter, rotatePoint } from './geometry';
import { createMockEditorContext } from './testContext';
import {
  buildCommittedTextElement,
  computeTextEditorBox,
  createPendingStandaloneText,
  createPendingTextForElement,
  findBoundLabelForContainer
} from './textEditing';
import { findTextTarget } from './textTarget';

function makeRegistry() {
  const registry = createElementRegistry();
  registerBuiltInElements(registry);
  return registry;
}

describe('textEditing core helpers', () => {
  it('creates pending box/arrow labels and finds transparent shapes inside their outline', () => {
    const registry = makeRegistry();
    const rect = rectangleElement.createDefault({
      id: 'r1',
      x: 100,
      y: 100,
      width: 120,
      height: 80
    });
    const diamond = diamondElement.createDefault({
      id: 'd1',
      x: 300,
      y: 100,
      width: 120,
      height: 80
    });
    const ellipse = ellipseElement.createDefault({
      id: 'e1',
      x: 500,
      y: 100,
      width: 120,
      height: 80
    });
    const arrow: ArrowElement = arrowElement.createDefault({
      id: 'a1',
      x: 100,
      y: 260,
      points: [
        [0, 0],
        [200, 0]
      ]
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, diamond, ellipse, arrow]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    // Interior of transparent shapes is hit by findTextTarget
    expect(findTextTarget(ctx, { x: 160, y: 140 }, 6, registry)?.id).toBe('r1');
    expect(findTextTarget(ctx, { x: 360, y: 140 }, 6, registry)?.id).toBe('d1');
    expect(findTextTarget(ctx, { x: 560, y: 140 }, 6, registry)?.id).toBe('e1');
    // Corner outside diamond polygon is NOT hit
    expect(findTextTarget(ctx, { x: 305, y: 105 }, 2, registry)).toBeUndefined();

    // Pending label for box shape is wrapped & centred inside textBox
    const boxPending = createPendingTextForElement(rect, ctx, registry);
    expect(boxPending?.isNew).toBe(true);
    expect(boxPending?.element).toMatchObject({
      containerId: 'r1',
      align: 'center',
      verticalAlign: 'middle',
      autoResize: false,
      x: 108,
      y: 108,
      width: 104,
      height: 64
    });

    // Pending label for arrow has labelPosition 0.5 and autoResize true
    const arrowPending = createPendingTextForElement(arrow, ctx, registry);
    expect(arrowPending?.isNew).toBe(true);
    expect(arrowPending?.element).toMatchObject({
      containerId: 'a1',
      labelPosition: 0.5,
      align: 'center',
      verticalAlign: 'middle',
      autoResize: true,
      x: 200,
      y: 260
    });
  });

  it('reuses existing bound labels, computes editor box and builds committed rounded text', () => {
    const registry = makeRegistry();
    const rect = rectangleElement.createDefault({
      id: 'r1',
      x: 50,
      y: 50,
      width: 140,
      height: 80
    });
    const existingLabel = {
      ...createPendingStandaloneText(
        { point: { x: 58, y: 78 }, autoResize: false },
        createMockEditorContext(),
        registry
      )!,
      id: 'lbl1',
      text: 'Hello',
      width: 124,
      height: 25,
      align: 'center' as const,
      verticalAlign: 'middle' as const,
      containerId: 'r1'
    } satisfies TextElement;

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, existingLabel]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    expect(findBoundLabelForContainer(ctx.getElements(), 'r1')?.id).toBe('lbl1');
    const reused = createPendingTextForElement(rect, ctx, registry);
    expect(reused?.isNew).toBe(false);
    expect(reused?.element.id).toBe('lbl1');

    const editorBox = computeTextEditorBox(
      existingLabel,
      'Hello\nWorld',
      ctx.getElements(),
      registry,
      ctx.measureText
    );
    expect(editorBox.shouldWrap).toBe(true);
    expect(editorBox.width).toBe(124);
    expect(editorBox.height).toBeGreaterThanOrEqual(50);

    const committed = buildCommittedTextElement(
      existingLabel,
      'Hi World',
      ctx.getElements(),
      registry,
      ctx.measureText
    );
    expect(committed.text).toBe('Hi World');
    expect(committed.width).toBe(124);
    expect(committed.height).toBe(25);
  });

  it('positions and commits labels inside rotated shapes (including off-center triangle text boxes)', () => {
    const registry = makeRegistry();
    const tri = {
      ...triangleElement.createDefault({
        id: 'tri1',
        x: 100,
        y: 100,
        width: 120,
        height: 80
      }),
      angle: Math.PI / 2
    };
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [tri]
      }
    });
    ctx.getElementDefinition = type => registry.get(type);

    const pending = createPendingTextForElement(tri, ctx, registry);
    expect(pending?.isNew).toBe(true);
    expect(pending?.element.angle).toBeCloseTo(Math.PI / 2, 6);

    const triCenter = boundsCenter({ x: 100, y: 100, width: 120, height: 80 });
    const unrotBox = triangleElement.textBox!(tri);
    const unrotCenter = {
      x: 100 + unrotBox.x + unrotBox.width / 2,
      y: 100 + unrotBox.y + unrotBox.height / 2
    };
    const expectedCenter = rotatePoint(unrotCenter, triCenter, Math.PI / 2);

    const pendingCenter = boundsCenter({
      x: pending!.element.x,
      y: pending!.element.y,
      width: pending!.element.width,
      height: pending!.element.height
    });
    expect(pendingCenter.x).toBeCloseTo(expectedCenter.x, 5);
    expect(pendingCenter.y).toBeCloseTo(expectedCenter.y, 5);

    const editorBox = computeTextEditorBox(
      pending!.element,
      'Peak',
      ctx.getElements(),
      registry,
      ctx.measureText
    );
    expect(editorBox.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(editorBox.x + editorBox.width / 2).toBeCloseTo(expectedCenter.x, 5);
    expect(editorBox.y + editorBox.height / 2).toBeCloseTo(expectedCenter.y, 5);

    const committed = buildCommittedTextElement(
      pending!.element,
      'Peak',
      ctx.getElements(),
      registry,
      ctx.measureText
    );
    expect(committed.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(committed.x + committed.width / 2).toBeCloseTo(expectedCenter.x, 5);
    expect(committed.y + committed.height / 2).toBeCloseTo(expectedCenter.y, 5);
  });

  describe('a text no shape holds', () => {
    const ctx = createMockEditorContext({});
    const long = 'word '.repeat(200).trim();
    const text = (over: Partial<TextElement> = {}) =>
      textElement.createDefault({ id: 't', x: 10, y: 20, text: '', ...over });
    const commit = (el: TextElement, value: string) =>
      buildCommittedTextElement(el, value, [], makeRegistry(), ctx.measureText);

    it('wraps at 40 times its font size when it is longer', () => {
      const committed = commit(text({ fontSize: 20 }), long);
      expect(committed).toMatchObject({ width: 800, autoResize: false, x: 10, y: 20 });
      expect(committed.height).toBeGreaterThan(25);
      const box = computeTextEditorBox(
        text({ fontSize: 20 }),
        long,
        [],
        makeRegistry(),
        ctx.measureText
      );
      expect(box).toMatchObject({ width: 800, shouldWrap: true });
    });

    it('stays as wide as its longest line when that fits', () => {
      const committed = commit(text(), 'short');
      expect(committed.autoResize).toBe(true);
      expect(committed.width).toBeLessThan(200);
    });

    it('keeps a width the user chose, and one that was wider already', () => {
      expect(commit(text({ autoResize: false, width: 1500 }), long).width).toBe(1500);
      const wide = commit(text({ autoResize: true, width: 2000 }), long);
      expect(wide.autoResize).toBe(true);
      expect(wide.width).toBeGreaterThan(800);
    });
  });
});
