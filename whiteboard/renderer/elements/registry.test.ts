import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type RectangleElement } from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { createElementRegistry, elementRegistry } from './registry';
import type { ElementDefinition } from './types';

function makeStubDefinition(type: 'rectangle'): ElementDefinition<RectangleElement> {
  return {
    type,
    capabilities: {
      styles: ['stroke', 'fill'],
      bindable: true,
      labelable: true,
      handles: 'box'
    },
    createDefault: input => ({
      id: input.id,
      type,
      x: input.x,
      y: input.y,
      width: input.width ?? 100,
      height: input.height ?? 60,
      angle: 0,
      seed: input.seed ?? 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
    }),
    parse: raw => parseRectangleElement(raw),
    bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
    hitTest: () => false,
    outline: el => ({
      kind: 'roundedRect',
      x: 0,
      y: 0,
      width: el.width,
      height: el.height,
      radius: 0
    }),
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };
}

describe('elementRegistry', () => {
  it('registers, looks up and rejects duplicate element types', () => {
    const registry = createElementRegistry();
    const def = makeStubDefinition('rectangle');

    registry.register(def);
    expect(registry.has('rectangle')).toBe(true);
    expect(registry.get('rectangle')).toBe(def);
    expect(registry.require('rectangle')).toBe(def);
    expect(registry.list()).toEqual([def]);

    expect(() => registry.register(makeStubDefinition('rectangle'))).toThrow(
      /Duplicate element id/
    );
    expect(() => registry.require('missing')).toThrow(/Unknown element id/);
  });

  it('exposes the shared elementRegistry singleton', () => {
    expect(Array.isArray(elementRegistry.list())).toBe(true);
  });
});
