import { describe, expect, it } from 'vitest';
import { createToolRegistry, toolRegistry } from './registry';
import type { ToolDefinition } from './types';

function makeStubTool(id: string): ToolDefinition {
  return {
    id,
    label: id,
    shortcuts: [id[0]],
    getCursor: () => 'crosshair',
    onPointerDown: () => null
  };
}

describe('toolRegistry', () => {
  it('registers, looks up and rejects duplicate tool ids', () => {
    const registry = createToolRegistry();
    const select = makeStubTool('select');

    registry.register(select);
    expect(registry.has('select')).toBe(true);
    expect(registry.get('select')).toBe(select);
    expect(registry.require('select')).toBe(select);
    expect(registry.list()).toEqual([select]);

    expect(() => registry.register(makeStubTool('select'))).toThrow(/Duplicate tool id/);
    expect(() => registry.require('missing')).toThrow(/Unknown tool id/);
  });

  it('exposes the shared toolRegistry singleton', () => {
    expect(Array.isArray(toolRegistry.list())).toBe(true);
  });
});
