import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type LineElement,
  type RectangleElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import {
  collectBoundLabelElements,
  getElementBounds,
  replaceElementsInScene,
  roundElementCoords,
  translateElement
} from './sceneHelpers';

describe('sceneHelpers', () => {
  const rect: RectangleElement = {
    id: 'r1',
    type: 'rectangle',
    x: 10.126,
    y: 20.999,
    width: 100.333,
    height: 50.666,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };

  it('translates and rounds element coordinates including relative points', () => {
    const moved = translateElement(rect, 5.555, -2.111, true);
    expect(moved.x).toBe(15.68);
    expect(moved.y).toBe(18.89);

    const line: LineElement = {
      ...rect,
      id: 'l1',
      type: 'line',
      points: [
        [0.004, 0.006],
        [40.126, 20.444]
      ]
    };
    const roundedLine = roundElementCoords(line);
    expect(roundedLine.x).toBe(10.13);
    expect(roundedLine.points).toEqual([
      [0, 0.01],
      [40.13, 20.44]
    ]);
  });

  it('collects bound labels, computes fallback bounds and replaces elements preserving order', () => {
    const label: TextElement = {
      id: 't1',
      type: 'text',
      x: 20,
      y: 30,
      width: 40,
      height: 20,
      angle: 0,
      seed: 2,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE,
      text: 'hi',
      font: 'normal',
      fontSize: 16,
      lineHeight: 1.2,
      align: 'center',
      verticalAlign: 'middle',
      autoResize: true,
      containerId: 'r1'
    };
    const scene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [rect, label]
    };

    expect(getElementBounds(rect)).toEqual({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height
    });
    expect(collectBoundLabelElements(scene.elements, new Set(['r1']))).toEqual([label]);

    const updated = replaceElementsInScene(scene, new Map([['r1', { ...rect, x: 99 }]]));
    expect(updated.elements.map(e => e.id)).toEqual(['r1', 't1']);
    expect(updated.elements[0].x).toBe(99);
  });
});
