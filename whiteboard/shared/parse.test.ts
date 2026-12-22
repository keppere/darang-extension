import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_SCENE_TYPE,
  createEmptyScene,
  type ArrowElement,
  type DiamondElement,
  type DrawElement,
  type EllipseElement,
  type LineElement,
  type RectangleElement,
  type TextElement,
  type TriangleElement,
  type WhiteboardScene
} from './format';
import {
  WHITEBOARD_LIMITS,
  parseArrowElement,
  parseDiamondElement,
  parseDrawElement,
  parseElement,
  parseEllipseElement,
  parseLineElement,
  parseRectangleElement,
  parseScene,
  parseSceneValue,
  parseTextElement,
  parseTriangleElement,
  serializeScene
} from './parse';

function fullSampleScene(): WhiteboardScene {
  const rect: RectangleElement = {
    id: 'r1',
    type: 'rectangle',
    x: 10.1234,
    y: 20.5678,
    width: 120,
    height: 80,
    angle: 0,
    seed: 11,
    groupIds: ['g1'],
    style: { ...DEFAULT_ELEMENT_STYLE, stroke: 'blue', fill: 'yellow', fillStyle: 'cross-hatch' }
  };
  const diamond: DiamondElement = {
    id: 'd1',
    type: 'diamond',
    x: 200,
    y: 30,
    width: 90,
    height: 90,
    angle: 0,
    seed: 12,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };
  const ellipse: EllipseElement = {
    id: 'e1',
    type: 'ellipse',
    x: 320,
    y: 40,
    width: 110,
    height: 70,
    angle: 0,
    seed: 13,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };
  const line: LineElement = {
    id: 'l1',
    type: 'line',
    x: 50,
    y: 150,
    width: 100,
    height: 0,
    angle: 0,
    seed: 14,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, strokeStyle: 'dashed', roughness: 0 },
    points: [
      [0, 0],
      [100, 0]
    ]
  };
  const arrow: ArrowElement = {
    id: 'a1',
    type: 'arrow',
    x: 130,
    y: 60,
    width: 70,
    height: 20,
    angle: 0,
    seed: 15,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, roughness: 2, corners: 'sharp' },
    points: [
      [0, 0],
      [70, 20]
    ],
    startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
    endBinding: { elementId: 'd1', anchor: [0, 0.5], mode: 'inside' },
    startHead: 'none',
    endHead: 'arrow'
  };
  const draw: DrawElement = {
    id: 'p1',
    type: 'draw',
    x: 10,
    y: 200,
    width: 40,
    height: 25,
    angle: 0,
    seed: 16,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    points: [
      [0, 0],
      [20, 15],
      [40, 25]
    ],
    pressures: [0.2, 0.7, 0.4]
  };
  const text: TextElement = {
    id: 't1',
    type: 'text',
    x: 20,
    y: 30,
    width: 100,
    height: 40,
    angle: 0,
    seed: 17,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    text: 'Service A',
    font: 'hand',
    fontSize: 16,
    lineHeight: 1.25,
    align: 'center',
    verticalAlign: 'middle',
    autoResize: false,
    containerId: 'r1',
    labelPosition: 0.5
  };
  const triangle: TriangleElement = {
    id: 'tr1',
    type: 'triangle',
    x: 460,
    y: 50,
    width: 100,
    height: 80,
    angle: 0,
    seed: 18,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };

  return {
    type: WHITEBOARD_SCENE_TYPE,
    version: 1,
    elements: [rect, diamond, ellipse, line, arrow, draw, text, triangle]
  };
}

describe('parseScene and serializeScene', () => {
  it('round-trips an empty scene and a full scene with all known element types', () => {
    const empty = createEmptyScene();
    expect(parseScene(serializeScene(empty))).toEqual({ kind: 'ok', scene: empty });

    const sample = fullSampleScene();
    const res = parseScene(serializeScene(sample));
    expect(res).toEqual({ kind: 'ok', scene: sample });
  });

  it('never rewrites fractional coordinates or values while parsing', () => {
    const sample = fullSampleScene();
    const res = parseScene(serializeScene(sample));
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;
    expect(res.scene.elements[0].x).toBe(10.1234);
    expect(res.scene.elements[0].y).toBe(20.5678);
  });

  it('keeps unknown fields on scene, elements, style and bindings and writes them back', () => {
    const base = fullSampleScene();
    const rawJson = JSON.stringify({
      ...base,
      sceneTag: 'arch-v1',
      elements: [
        {
          ...base.elements[4],
          locked: true,
          meta: { author: 'pere', tags: [1, 'a'] },
          style: { ...base.elements[4].style, opacity: 0.75 },
          startBinding: { ...(base.elements[4] as ArrowElement).startBinding, gap: 6 }
        }
      ]
    });

    const res = parseScene(rawJson);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;

    const roundTripped = JSON.parse(serializeScene(res.scene)) as Record<string, unknown>;
    expect(roundTripped.sceneTag).toBe('arch-v1');
    const el = (roundTripped.elements as Array<Record<string, unknown>>)[0];
    expect(el.locked).toBe(true);
    expect(el.meta).toEqual({ author: 'pere', tags: [1, 'a'] });
    expect((el.style as Record<string, unknown>).opacity).toBe(0.75);
    expect((el.startBinding as Record<string, unknown>).gap).toBe(6);
  });

  it('keeps unknown element types whole inside v1 scenes', () => {
    const rawJson = JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: 1,
      elements: [
        {
          id: 'u1',
          type: 'sticky-note',
          x: 15,
          y: 25,
          width: 140,
          height: 140,
          body: 'Remember backups',
          customList: [{ a: 1 }]
        }
      ]
    });

    const res = parseScene(rawJson);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;

    expect(res.scene.elements).toHaveLength(1);
    const writtenBack = JSON.parse(serializeScene(res.scene)) as {
      elements: Array<Record<string, unknown>>;
    };
    expect(writtenBack.elements[0]).toEqual({
      id: 'u1',
      type: 'sticky-note',
      x: 15,
      y: 25,
      width: 140,
      height: 140,
      body: 'Remember backups',
      customList: [{ a: 1 }]
    });
  });

  it('opens higher-version scenes as readonly while preserving version and future elements', () => {
    const sample = fullSampleScene();
    const rawJson = JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: 2,
      futureSceneFlag: 'yes',
      elements: [
        { ...sample.elements[0], angle: 0.785 },
        {
          ...sample.elements[4],
          endHead: 'crowsfoot',
          futureArrowProp: 42
        },
        {
          id: 'frame-1',
          type: 'frame',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          title: 'Cluster'
        }
      ]
    });

    const res = parseScene(rawJson);
    expect(res.kind).toBe('readonly');
    if (res.kind !== 'readonly') return;

    expect(res.version).toBe(2);
    expect(res.scene.version).toBe(2);
    expect(res.scene.elements).toHaveLength(3);
    const serialized = JSON.parse(serializeScene(res.scene)) as {
      version: number;
      futureSceneFlag: string;
      elements: Array<Record<string, unknown>>;
    };
    expect(serialized.version).toBe(2);
    expect(serialized.futureSceneFlag).toBe('yes');
    expect(serialized.elements[0].angle).toBe(0.785);
    expect(serialized.elements[1].endHead).toBe('crowsfoot');
    expect(serialized.elements[1].futureArrowProp).toBe(42);
    expect(serialized.elements[2].type).toBe('frame');
  });

  it('returns error result for unreadable JSON, invalid header, invalid version or duplicate ids', () => {
    expect(parseScene('{broken').kind).toBe('error');
    expect(parseScene('null').kind).toBe('error');
    expect(parseScene('[]').kind).toBe('error');
    expect(parseScene(JSON.stringify({ type: 'other', version: 1, elements: [] })).kind).toBe(
      'error'
    );
    expect(
      parseScene(JSON.stringify({ type: WHITEBOARD_SCENE_TYPE, version: 0, elements: [] })).kind
    ).toBe('error');
    expect(
      parseScene(JSON.stringify({ type: WHITEBOARD_SCENE_TYPE, version: 1.5, elements: [] })).kind
    ).toBe('error');
    expect(
      parseScene(JSON.stringify({ type: WHITEBOARD_SCENE_TYPE, version: 1, elements: 'no' })).kind
    ).toBe('error');

    const rect = fullSampleScene().elements[0];
    expect(
      parseScene(
        JSON.stringify({ type: WHITEBOARD_SCENE_TYPE, version: 1, elements: [rect, rect] })
      ).kind
    ).toBe('error');
  });

  it('drops prototype keys at every level including inside unknown data', () => {
    const payload = `{
      "type": "darang-whiteboard",
      "version": 1,
      "__proto__": { "pollutedRoot": true },
      "constructor": { "bad": 1 },
      "prototype": { "bad": 2 },
      "sceneExtra": {
        "__proto__": { "pollutedNested": true },
        "constructor": "drop",
        "prototype": "drop",
        "safe": 123
      },
      "elements": [
        {
          "id": "u1",
          "type": "future-widget",
          "x": 0,
          "y": 0,
          "width": 50,
          "height": 50,
          "__proto__": { "pollutedEl": true },
          "constructor": "drop",
          "prototype": "drop",
          "style": { "stroke": "default", "prototype": "drop" },
          "nested": [{ "constructor": 1, "ok": true }]
        }
      ]
    }`;

    const res = parseScene(payload);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;

    expect(({} as Record<string, unknown>).pollutedRoot).toBeUndefined();
    expect(({} as Record<string, unknown>).pollutedNested).toBeUndefined();
    expect(({} as Record<string, unknown>).pollutedEl).toBeUndefined();

    const sceneRecord = res.scene as unknown as Record<string, unknown>;
    expect(Object.hasOwn(sceneRecord, '__proto__')).toBe(false);
    expect(Object.hasOwn(sceneRecord, 'constructor')).toBe(false);
    expect(Object.hasOwn(sceneRecord, 'prototype')).toBe(false);
    expect(sceneRecord.sceneExtra).toEqual({ safe: 123 });

    const elRecord = res.scene.elements[0] as unknown as Record<string, unknown>;
    expect(Object.hasOwn(elRecord, '__proto__')).toBe(false);
    expect(Object.hasOwn(elRecord, 'constructor')).toBe(false);
    expect(Object.hasOwn(elRecord, 'prototype')).toBe(false);
    expect(elRecord.style).toEqual({ stroke: 'default' });
    expect(elRecord.nested).toEqual([{ ok: true }]);
  });

  it('rejects non-plain objects with mutated prototypes passed directly to parseSceneValue', () => {
    const mutated = Object.create({ polluted: true }) as Record<string, unknown>;
    mutated.type = WHITEBOARD_SCENE_TYPE;
    mutated.version = 1;
    mutated.elements = [];
    expect(parseSceneValue(mutated).kind).toBe('error');
  });

  it('requires finite numbers everywhere including inside unknown data', () => {
    const base = fullSampleScene();
    expect(
      parseSceneValue({
        ...base,
        elements: [{ ...base.elements[0], x: Number.NaN }]
      }).kind
    ).toBe('error');
    expect(
      parseSceneValue({
        ...base,
        elements: [{ ...base.elements[0], width: Number.POSITIVE_INFINITY }]
      }).kind
    ).toBe('error');
    expect(
      parseSceneValue({
        ...base,
        elements: [{ ...base.elements[0], customScore: Number.NaN }]
      }).kind
    ).toBe('error');
    expect(
      parseSceneValue({
        ...base,
        elements: [{ ...base.elements[0], customList: [1, Number.NEGATIVE_INFINITY] }]
      }).kind
    ).toBe('error');
  });

  it('enforces caps on input length, elements, points, text length, ids and nesting', () => {
    expect(parseScene(' '.repeat(WHITEBOARD_LIMITS.maxInputLength + 1)).kind).toBe('error');

    const baseRect = fullSampleScene().elements[0];
    const tooManyElements = Array.from({ length: WHITEBOARD_LIMITS.maxElements + 1 }, (_, i) => ({
      ...baseRect,
      id: `r-${i}`
    }));
    expect(
      parseSceneValue({
        type: WHITEBOARD_SCENE_TYPE,
        version: 1,
        elements: tooManyElements
      }).kind
    ).toBe('error');

    const tooManyPoints = Array.from(
      { length: WHITEBOARD_LIMITS.maxPointsPerElement + 1 },
      (_, i) => [i, i] as [number, number]
    );
    expect(
      parseSceneValue({
        type: WHITEBOARD_SCENE_TYPE,
        version: 1,
        elements: [{ ...fullSampleScene().elements[5], points: tooManyPoints }]
      }).kind
    ).toBe('error');

    expect(
      parseSceneValue({
        type: WHITEBOARD_SCENE_TYPE,
        version: 1,
        elements: [
          {
            ...fullSampleScene().elements[6],
            text: 'a'.repeat(WHITEBOARD_LIMITS.maxTextLength + 1)
          }
        ]
      }).kind
    ).toBe('error');

    expect(
      parseSceneValue({
        type: WHITEBOARD_SCENE_TYPE,
        version: 1,
        elements: [
          {
            ...baseRect,
            id: 'x'.repeat(WHITEBOARD_LIMITS.maxIdLength + 1)
          }
        ]
      }).kind
    ).toBe('error');

    let deeplyNested: Record<string, unknown> = { leaf: true };
    for (let i = 0; i <= WHITEBOARD_LIMITS.maxUnknownNestingDepth + 1; i += 1) {
      deeplyNested = { child: deeplyNested };
    }
    expect(
      parseSceneValue({
        type: WHITEBOARD_SCENE_TYPE,
        version: 1,
        elements: [{ ...baseRect, extra: deeplyNested }]
      }).kind
    ).toBe('error');
  });

  it('rejects mismatched pressures, out-of-range bindings and invalid enum values in v1', () => {
    const sample = fullSampleScene();
    const arrow = sample.elements[4] as ArrowElement;
    const draw = sample.elements[5] as DrawElement;
    const text = sample.elements[6] as TextElement;

    expect(
      parseSceneValue({
        ...sample,
        elements: [
          { ...arrow, startBinding: { elementId: 'r1', anchor: [1.5, 0.5], mode: 'orbit' } }
        ]
      }).kind
    ).toBe('error');

    expect(
      parseSceneValue({
        ...sample,
        elements: [{ ...arrow, endHead: 'crowsfoot' }]
      }).kind
    ).toBe('error');

    expect(
      parseSceneValue({
        ...sample,
        elements: [{ ...draw, pressures: [0.5] }]
      }).kind
    ).toBe('error');

    expect(
      parseSceneValue({
        ...sample,
        elements: [{ ...text, labelPosition: 1.2 }]
      }).kind
    ).toBe('error');
  });

  it('provides per-element parser helpers', () => {
    const sample = fullSampleScene();
    expect(parseElement(sample.elements[0])).toEqual(sample.elements[0]);
    expect(parseRectangleElement(sample.elements[0])).toEqual(sample.elements[0]);
    expect(parseRectangleElement(sample.elements[1])).toBeNull();
    expect(parseDiamondElement(sample.elements[1])).toEqual(sample.elements[1]);
    expect(parseEllipseElement(sample.elements[2])).toEqual(sample.elements[2]);
    expect(parseLineElement(sample.elements[3])).toEqual(sample.elements[3]);
    expect(parseArrowElement(sample.elements[4])).toEqual(sample.elements[4]);
    expect(parseDrawElement(sample.elements[5])).toEqual(sample.elements[5]);
    expect(parseTextElement(sample.elements[6])).toEqual(sample.elements[6]);
    expect(parseTriangleElement(sample.elements[7])).toEqual(sample.elements[7]);
    expect(parseTriangleElement(sample.elements[0])).toBeNull();
  });
});

describe('linear path type', () => {
  const arrow = {
    id: 'a1',
    type: 'arrow',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    points: [
      [0, 0],
      [10, 10]
    ],
    startHead: 'none',
    endHead: 'arrow'
  };

  it.each(['arrow', 'line'])(
    'keeps a valid pathType on a %s and leaves a missing one out',
    type => {
      expect(parseElement({ ...arrow, type, pathType: 'elbow' })).toMatchObject({
        pathType: 'elbow'
      });
      expect(parseElement({ ...arrow, type })).not.toHaveProperty('pathType');
    }
  );

  it.each(['arrow', 'line'])('rejects an unknown pathType on a %s', type => {
    expect(parseElement({ ...arrow, type, pathType: 'zigzag' })).toBeNull();
  });

  it('validates optional binding.axis and preserves valid values', () => {
    const withAxis = parseElement({
      ...arrow,
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0.5, 0], mode: 'orbit', axis: 'vertical' }
    }) as ArrowElement | null;
    expect(withAxis?.startBinding?.axis).toBe('horizontal');
    expect(withAxis?.endBinding?.axis).toBe('vertical');

    const withoutAxis = parseElement({
      ...arrow,
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' }
    }) as ArrowElement | null;
    expect(withoutAxis?.startBinding).not.toHaveProperty('axis');

    expect(
      parseElement({
        ...arrow,
        startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'diagonal' }
      })
    ).toBeNull();
  });
});
