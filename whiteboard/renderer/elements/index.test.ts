import { describe, expect, it } from 'vitest';
import { KNOWN_ELEMENT_TYPES, type UnknownElement } from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import {
  createElementRegistry,
  drawElementOrPlaceholder,
  drawUnsupportedElement,
  getUnsupportedElementBounds,
  hitTestUnsupportedElement,
  registerBuiltInElements
} from './index';

describe('registerBuiltInElements', () => {
  it('registers all known element types and is idempotent per registry', () => {
    const regA = createElementRegistry();
    const regB = createElementRegistry();

    registerBuiltInElements(regA);
    registerBuiltInElements(regA);
    registerBuiltInElements(regB);

    for (const type of KNOWN_ELEMENT_TYPES) {
      expect(regA.has(type)).toBe(true);
      expect(regB.has(type)).toBe(true);
    }
    expect(regA.list()).toHaveLength(KNOWN_ELEMENT_TYPES.length);
  });
});

describe('unsupported element placeholder', () => {
  const env = createMockMeasureEnv();
  const unknownEl: UnknownElement = {
    id: 'u1',
    type: 'future-sticky-note',
    x: 40,
    y: 60,
    width: 140,
    height: 90,
    angle: 0
  };

  it('draws a dashed placeholder box with semantic colours and skips label on tiny boxes', () => {
    const ops = drawUnsupportedElement(unknownEl);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({
      kind: 'path',
      stroke: 'gray',
      fill: 'transparent',
      strokeStyle: 'dashed'
    });
    expect(ops[1]).toMatchObject({
      kind: 'text',
      text: 'Unsupported element',
      color: 'gray',
      align: 'center',
      verticalAlign: 'middle'
    });

    const tinyOps = drawUnsupportedElement({
      ...unknownEl,
      id: 'u-tiny',
      width: 24,
      height: 16
    });
    expect(tinyOps).toHaveLength(1);
    expect(tinyOps[0].kind).toBe('path');
  });

  it('computes bounds, hit-tests and falls back in drawElementOrPlaceholder', () => {
    expect(getUnsupportedElementBounds(unknownEl)).toEqual({
      x: 40,
      y: 60,
      width: 140,
      height: 90
    });
    expect(hitTestUnsupportedElement(unknownEl, { x: 100, y: 100 }, 2)).toBe(true);
    expect(hitTestUnsupportedElement(unknownEl, { x: 10, y: 10 }, 2)).toBe(false);

    const reg = createElementRegistry();
    registerBuiltInElements(reg);

    expect(drawElementOrPlaceholder(reg, unknownEl, { measureText: env.measureText })).toEqual(
      drawUnsupportedElement(unknownEl)
    );

    const rectDef = reg.require('rectangle');
    const rect = rectDef.createDefault({ id: 'r1', x: 0, y: 0, width: 80, height: 40 });
    expect(drawElementOrPlaceholder(reg, rect, { measureText: env.measureText })).toEqual(
      rectDef.draw(rect, { measureText: env.measureText })
    );
  });
});
