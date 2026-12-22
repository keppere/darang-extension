import { describe, expect, it } from 'vitest';
import { createDefinitionRegistry } from './registry';

interface SampleItem {
  id: string;
  label: string;
}

describe('createDefinitionRegistry', () => {
  it('registers, looks up, requires, lists in insertion order and clears entries', () => {
    const reg = createDefinitionRegistry<SampleItem>('sample', item => item.id);
    const a: SampleItem = { id: 'a', label: 'Alpha' };
    const b: SampleItem = { id: 'b', label: 'Beta' };

    reg.register(a);
    reg.register(b);

    expect(reg.has('a')).toBe(true);
    expect(reg.has('missing')).toBe(false);
    expect(reg.get('a')).toBe(a);
    expect(reg.get('missing')).toBeUndefined();
    expect(reg.require('b')).toBe(b);
    expect(reg.list()).toEqual([a, b]);

    reg.clear();
    expect(reg.list()).toEqual([]);
    expect(reg.has('a')).toBe(false);
  });

  it('rejects duplicate, empty and unknown ids', () => {
    const reg = createDefinitionRegistry<SampleItem>('widget', item => item.id);
    reg.register({ id: 'one', label: 'One' });

    expect(() => reg.register({ id: 'one', label: 'Duplicate' })).toThrow(/Duplicate widget id/);
    expect(() => reg.register({ id: '', label: 'Empty' })).toThrow(/non-empty/);
    expect(() => reg.require('nope')).toThrow(/Unknown widget id/);
  });
});
