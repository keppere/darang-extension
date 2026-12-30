import { describe, expect, it } from 'vitest';
import {
  createEmptyScene,
  type FillColorId,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import {
  ellipseElement,
  lineElement,
  rectangleElement,
  registerBuiltInElements,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createSelectTool } from '@ext/whiteboard/renderer/tools/select';
import { createMockEditorContext, createScenePointerEvent } from './testContext';
import { findTextTarget } from './textTarget';

const registry = createElementRegistry();
registerBuiltInElements(registry);

function boardOf(...elements: WhiteboardElement[]) {
  const ctx = createMockEditorContext({ scene: { ...createEmptyScene(), elements } });
  ctx.getElementDefinition = type => registry.get(type);
  return ctx;
}

function rect(id: string, x: number, size: number, fill: FillColorId = 'transparent') {
  return rectangleElement.createDefault({
    id,
    x,
    y: x,
    width: size,
    height: size,
    style: { fill }
  });
}

const CENTER = { x: 100, y: 100 };
const targetAt = (...elements: WhiteboardElement[]) =>
  findTextTarget(boardOf(...elements), CENTER, 6, registry)?.id;

describe('findTextTarget', () => {
  it('counts the inside of a shape without a fill as the shape', () => {
    expect(targetAt(rect('box', 0, 200))).toBe('box');
    expect(targetAt(rect('elsewhere', 300, 50))).toBeUndefined();
    const ellipse = ellipseElement.createDefault({ id: 'e', x: 95, y: 95, width: 90, height: 90 });
    expect(targetAt(ellipse)).toBeUndefined();
  });

  it('takes a text or a shape that lies on top', () => {
    const text = textElement.createDefault({
      id: 'note',
      x: 80,
      y: 80,
      width: 60,
      height: 40,
      text: 'note'
    });
    expect(targetAt(rect('box', 0, 200), text)).toBe('note');
    expect(targetAt(rect('box', 0, 200), rect('top', 50, 200))).toBe('top');
    expect(targetAt(rect('box', 0, 200), rect('top', 50, 200, 'blue'))).toBe('top');
    expect(targetAt(rect('below', 0, 200, 'blue'), rect('top', 50, 100))).toBe('top');
  });

  it('reaches what is seen through a frame drawn later', () => {
    const text = textElement.createDefault({
      id: 'note',
      x: 80,
      y: 80,
      width: 60,
      height: 40,
      text: 'note'
    });
    const line = lineElement.createDefault({
      id: 'line',
      x: 50,
      y: 100,
      points: [
        [0, 0],
        [100, 0]
      ]
    });
    const frame = rect('frame', 0, 200);
    expect(targetAt(text, frame)).toBe('note');
    expect(targetAt(line, frame)).toBe('line');
    expect(targetAt(rect('inner', 50, 100, 'blue'), frame)).toBe('inner');
    expect(targetAt(rect('inner', 50, 100), frame)).toBe('inner');
  });

  it('finds the shape behind its own label', () => {
    const label = textElement.createDefault({
      id: 'label',
      x: 80,
      y: 80,
      width: 60,
      height: 40,
      text: 'label',
      containerId: 'box'
    });
    expect(targetAt(rect('box', 0, 200), label)).toBe('box');
  });
});

describe('double click with the select tool', () => {
  it('writes the label of a shape without a fill, not a loose text', () => {
    const ctx = boardOf(rect('box', 0, 200));
    createSelectTool({ elements: registry }).onDoubleClick?.(
      createScenePointerEvent({ point: CENTER }),
      ctx
    );
    expect(ctx.getPreviewElements()).toMatchObject([{ type: 'text', containerId: 'box' }]);
  });
});
