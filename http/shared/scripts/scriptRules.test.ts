import { describe, expect, it } from 'vitest';
import { changeHeader } from './scriptRules';

const headers = [
  { name: 'A', value: '1' },
  { name: 'B', value: '2' },
  { name: 'a', value: '3' }
];

describe('changeHeader', () => {
  it('puts one header where the first of its name was', () => {
    expect(changeHeader(headers, { kind: 'set', name: 'a', value: '4' })).toEqual([
      { name: 'a', value: '4' },
      { name: 'B', value: '2' }
    ]);
  });

  it('adds a new one last, and removes all of a name', () => {
    expect(changeHeader(headers, { kind: 'set', name: 'C', value: '4' })).toHaveLength(4);
    expect(changeHeader(headers, { kind: 'remove', name: 'a' })).toEqual([
      { name: 'B', value: '2' }
    ]);
  });
});
