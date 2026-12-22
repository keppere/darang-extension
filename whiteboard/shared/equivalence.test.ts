import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type LineElement,
  type RectangleElement,
  type WhiteboardScene
} from './format';
import {
  areWhiteboardContentsEquivalent,
  areWhiteboardScenesEquivalent,
  areWhiteboardSnapshotsEquivalent,
  canonicalWhiteboardJson
} from './equivalence';

const rect = (id: string, extra: Record<string, unknown> = {}): RectangleElement => ({
  id,
  type: 'rectangle',
  x: 10,
  y: 20,
  width: 100,
  height: 50,
  angle: 0,
  seed: 7,
  groupIds: ['g1', 'g2'],
  style: DEFAULT_ELEMENT_STYLE,
  ...extra
});

describe('whiteboard canonical equivalence', () => {
  it('treats scenes with different whitespace and key ordering as equivalent', () => {
    const sceneA = JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          id: 'r1',
          type: 'rectangle',
          x: 10,
          y: 20,
          width: 100,
          height: 50,
          angle: 0,
          seed: 7,
          groupIds: ['g1'],
          style: DEFAULT_ELEMENT_STYLE,
          extra: { alpha: 1, beta: { x: 10, y: 20 } }
        }
      ],
      sceneMeta: { z: true, a: false }
    });

    const sceneB = JSON.stringify(
      {
        sceneMeta: { a: false, z: true },
        elements: [
          {
            extra: { beta: { y: 20, x: 10 }, alpha: 1 },
            style: {
              corners: 'round',
              roughness: 1,
              strokeStyle: 'solid',
              strokeWidth: 2,
              fillStyle: 'hachure',
              fill: 'transparent',
              stroke: 'default'
            },
            groupIds: ['g1'],
            seed: 7,
            angle: 0,
            height: 50,
            width: 100,
            y: 20,
            x: 10,
            type: 'rectangle',
            id: 'r1'
          }
        ],
        version: 1,
        type: WHITEBOARD_SCENE_TYPE
      },
      null,
      2
    );

    expect(areWhiteboardContentsEquivalent(sceneA, sceneB)).toBe(true);
  });

  it('treats -0 and 0, and omitted vs undefined optional properties, as equivalent', () => {
    const a: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          id: 'a1',
          type: 'arrow',
          x: -0,
          y: 0,
          width: 50,
          height: 0,
          angle: -0,
          seed: 1,
          groupIds: [],
          style: DEFAULT_ELEMENT_STYLE,
          points: [
            [-0, 0],
            [50, -0]
          ],
          startHead: 'none',
          endHead: 'arrow',
          startBinding: undefined
        } satisfies ArrowElement
      ]
    };
    const b: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          id: 'a1',
          type: 'arrow',
          x: 0,
          y: 0,
          width: 50,
          height: 0,
          angle: 0,
          seed: 1,
          groupIds: [],
          style: DEFAULT_ELEMENT_STYLE,
          points: [
            [0, 0],
            [50, 0]
          ],
          startHead: 'none',
          endHead: 'arrow'
        } satisfies ArrowElement
      ]
    };

    expect(canonicalWhiteboardJson(a)).toBe(canonicalWhiteboardJson(b));
    expect(areWhiteboardScenesEquivalent(a, b)).toBe(true);
  });

  it('distinguishes layer order, point order, group order, version and unknown fields', () => {
    const r1 = rect('r1');
    const r2 = rect('r2');

    const base: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [r1, r2]
    };
    const reorderedLayers: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [r2, r1]
    };
    expect(areWhiteboardScenesEquivalent(base, reorderedLayers)).toBe(false);

    const lineA: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          ...r1,
          type: 'line',
          points: [
            [0, 0],
            [10, 10]
          ]
        } satisfies LineElement
      ]
    };
    const lineB: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          ...r1,
          type: 'line',
          points: [
            [10, 10],
            [0, 0]
          ]
        } satisfies LineElement
      ]
    };
    expect(areWhiteboardScenesEquivalent(lineA, lineB)).toBe(false);

    const regroupped: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [{ ...r1, groupIds: ['g2', 'g1'] }, r2]
    };
    expect(areWhiteboardScenesEquivalent(base, regroupped)).toBe(false);

    const unknownChanged: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [rect('r1', { customFlag: 1 }), r2]
    };
    expect(areWhiteboardScenesEquivalent(base, unknownChanged)).toBe(false);

    const v2: WhiteboardScene = { ...base, version: 2 };
    expect(areWhiteboardScenesEquivalent(base, v2)).toBe(false);
  });

  it('compares higher-version readonly scenes canonically and fails closed on unreadable JSON', () => {
    const v2a = JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: 2,
      elements: [{ id: 'f1', type: 'frame', x: 0, y: 0, width: 100, height: 100, b: 2, a: 1 }]
    });
    const v2b = JSON.stringify({
      version: 2,
      type: WHITEBOARD_SCENE_TYPE,
      elements: [{ a: 1, b: 2, height: 100, width: 100, y: 0, x: 0, type: 'frame', id: 'f1' }]
    });
    expect(areWhiteboardContentsEquivalent(v2a, v2b)).toBe(true);

    expect(areWhiteboardContentsEquivalent('{broken', v2b)).toBe(false);
    expect(areWhiteboardContentsEquivalent('{broken', '{also-broken')).toBe(false);
    expect(areWhiteboardContentsEquivalent('{broken', '{broken')).toBe(true);
  });

  it('compares snapshots by both name and canonical content', () => {
    const contentA = JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [rect('r1')]
    });
    const contentB = JSON.stringify({
      elements: [rect('r1')],
      version: 1,
      type: WHITEBOARD_SCENE_TYPE
    });

    expect(
      areWhiteboardSnapshotsEquivalent(
        { name: 'Architecture', content: contentA },
        { name: 'Architecture', content: contentB }
      )
    ).toBe(true);
    expect(
      areWhiteboardSnapshotsEquivalent(
        { name: 'Architecture', content: contentA },
        { name: 'Architecture v2', content: contentB }
      )
    ).toBe(false);
  });
});
