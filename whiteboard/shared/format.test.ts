import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  FILL_COLOR_IDS,
  KNOWN_ELEMENT_TYPES,
  STROKE_COLOR_IDS,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  createEmptyScene,
  isFillColorId,
  isKnownElement,
  isKnownElementType,
  isStrokeColorId,
  type RectangleElement,
  type UnknownElement
} from './format';

describe('whiteboard format definitions', () => {
  it('creates an empty v1 scene', () => {
    const scene = createEmptyScene();
    expect(scene).toEqual({
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: []
    });
    expect(scene.version).toBe(1);
    expect(scene.type).toBe('darang-whiteboard');
  });

  it('validates stroke and fill colour ids', () => {
    for (const id of STROKE_COLOR_IDS) {
      expect(isStrokeColorId(id)).toBe(true);
      expect(isFillColorId(id)).toBe(true);
    }
    expect(isStrokeColorId('transparent')).toBe(false);
    expect(isFillColorId('transparent')).toBe(true);
    expect(FILL_COLOR_IDS).toContain('transparent');
    expect(isStrokeColorId('#ffffff')).toBe(false);
    expect(isFillColorId('rgb(0,0,0)')).toBe(false);
    expect(isStrokeColorId(null)).toBe(false);
  });

  it('distinguishes known and unknown elements', () => {
    for (const kind of KNOWN_ELEMENT_TYPES) {
      expect(isKnownElementType(kind)).toBe(true);
    }
    expect(isKnownElementType('sticky')).toBe(false);
    expect(isKnownElementType(123)).toBe(false);

    const rect: RectangleElement = {
      id: 'r1',
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };
    const unknown: UnknownElement = {
      id: 'u1',
      type: 'future-frame',
      x: 10,
      y: 20,
      width: 200,
      height: 150
    };

    expect(isKnownElement(rect)).toBe(true);
    expect(isKnownElement(unknown)).toBe(false);
  });
});
