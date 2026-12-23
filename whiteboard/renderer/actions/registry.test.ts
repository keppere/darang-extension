import { describe, expect, it } from 'vitest';
import { actionRegistry, createActionRegistry } from './registry';
import type { ActionDefinition } from './types';

function makeStubAction(id: string): ActionDefinition {
  return {
    id,
    label: id,
    surfaces: ['toolbar'],
    isEnabled: ctx => ctx.mode === 'edit',
    run: () => {}
  };
}

describe('actionRegistry', () => {
  it('registers, looks up and rejects duplicate action ids', () => {
    const registry = createActionRegistry();
    const undo = makeStubAction('undo');

    registry.register(undo);
    expect(registry.has('undo')).toBe(true);
    expect(registry.get('undo')).toBe(undo);
    expect(registry.require('undo')).toBe(undo);
    expect(registry.list()).toEqual([undo]);

    expect(() => registry.register(makeStubAction('undo'))).toThrow(/Duplicate action id/);
    expect(() => registry.require('missing')).toThrow(/Unknown action id/);
  });

  it('exposes the shared actionRegistry singleton', () => {
    expect(Array.isArray(actionRegistry.list())).toBe(true);
  });
});
