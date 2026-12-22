import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type DrawElement,
  type RectangleElement,
  type TextElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { formatWhiteboardSceneForAi } from './aiContext';

function makeScene(elements: WhiteboardScene['elements']): WhiteboardScene {
  return {
    type: WHITEBOARD_SCENE_TYPE,
    version: WHITEBOARD_FORMAT_VERSION,
    elements
  };
}

describe('formatWhiteboardSceneForAi', () => {
  it('returns empty string for an empty scene', () => {
    expect(formatWhiteboardSceneForAi(makeScene([]))).toBe('');
  });

  it('folds bound labels onto containers, strips default styles, and compacts draw strokes', () => {
    const rect: RectangleElement = {
      id: 'r1',
      type: 'rectangle',
      x: 100.4,
      y: 50.6,
      width: 160,
      height: 70,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE, stroke: 'blue' }
    };
    const rectLabel: TextElement = {
      id: 'lbl-1',
      type: 'text',
      x: 108,
      y: 60,
      width: 144,
      height: 25,
      angle: 0,
      seed: 2,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE },
      text: 'API Gateway',
      font: 'hand',
      fontSize: 20,
      lineHeight: 1.25,
      align: 'center',
      verticalAlign: 'middle',
      autoResize: false,
      containerId: 'r1'
    };
    const arrow: ArrowElement = {
      id: 'a1',
      type: 'arrow',
      x: 266,
      y: 85,
      width: 100,
      height: 0,
      angle: 0,
      seed: 3,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE },
      points: [
        [0, 0],
        [100, 0]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      startHead: 'none',
      endHead: 'arrow',
      pathType: 'elbow'
    };
    const draw: DrawElement = {
      id: 'd1',
      type: 'draw',
      x: 10,
      y: 10,
      width: 40,
      height: 20,
      angle: 0,
      seed: 4,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE },
      points: [
        [0, 0],
        [10, 5],
        [20, 12],
        [40, 20]
      ],
      pressures: [0.5, 0.6, 0.7, 0.8]
    };

    const json = formatWhiteboardSceneForAi(makeScene([rect, rectLabel, arrow, draw]), {
      readOnly: true
    });
    const parsed = JSON.parse(json) as {
      elementCount: number;
      readOnly?: boolean;
      bounds: { minX: number; minY: number; width: number; height: number };
      elements: Array<Record<string, unknown>>;
    };

    expect(parsed.elementCount).toBe(3);
    expect(parsed.readOnly).toBe(true);
    expect(parsed.bounds).toEqual({ minX: 10, minY: 10, width: 356, height: 111 });

    expect(parsed.elements[0]).toEqual({
      id: 'r1',
      type: 'rectangle',
      x: 100,
      y: 51,
      width: 160,
      height: 70,
      style: { stroke: 'blue' },
      label: 'API Gateway'
    });
    expect(parsed.elements[1]).toEqual({
      id: 'a1',
      type: 'arrow',
      x: 266,
      y: 85,
      width: 100,
      height: 0,
      points: [
        [0, 0],
        [100, 0]
      ],
      pathType: 'elbow',
      startBinding: { elementId: 'r1', anchor: [1, 0.5] }
    });
    expect(parsed.elements[2]).toEqual({
      id: 'd1',
      type: 'draw',
      x: 10,
      y: 10,
      width: 40,
      height: 20,
      pointCount: 4
    });
    expect(parsed.elements[2].points).toBeUndefined();
  });

  it('caps element count at 80 and reports omittedCount', () => {
    const boxes: RectangleElement[] = Array.from({ length: 95 }, (_, idx) => ({
      id: `box-${idx}`,
      type: 'rectangle',
      x: idx * 20,
      y: 0,
      width: 100,
      height: 50,
      angle: 0,
      seed: idx + 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE }
    }));

    const parsed = JSON.parse(formatWhiteboardSceneForAi(makeScene(boxes))) as {
      elementCount: number;
      elements: unknown[];
      omittedCount?: number;
    };

    expect(parsed.elementCount).toBe(95);
    expect(parsed.elements).toHaveLength(80);
    expect(parsed.omittedCount).toBe(15);
  });
});
