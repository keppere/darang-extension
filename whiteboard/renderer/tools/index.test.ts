import { describe, expect, it } from 'vitest';
import { createToolRegistry } from './registry';
import { registerBuiltInTools } from './index';

describe('registerBuiltInTools', () => {
  it('registers all built-in tools in canonical plan 3.5 order idempotently', () => {
    const registry = createToolRegistry();
    registerBuiltInTools(registry);
    registerBuiltInTools(registry);

    expect(registry.list().map(t => t.id)).toEqual([
      'select',
      'hand',
      'rectangle',
      'diamond',
      'ellipse',
      'line',
      'arrow',
      'pen',
      'draw-to-shape',
      'text',
      'eraser'
    ]);
    expect(registry.list().map(t => t.shortcuts[0])).toEqual([
      'v',
      'h',
      'r',
      'd',
      'o',
      'l',
      'a',
      'p',
      's',
      't',
      'e'
    ]);
  });
});
