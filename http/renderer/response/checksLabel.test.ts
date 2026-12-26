import { expect, it } from 'vitest';
import { checksLabelOf } from './checksLabel';

it('counts the values that were saved', () => {
  const saved = { id: 'a', variable: 'a' };
  const lost = { id: 'b', variable: 'b', problem: 'The path finds nothing.' };
  expect(checksLabelOf({})).toBeUndefined();
  expect(checksLabelOf({ captured: [saved] })).toBe('Captured (1)');
  expect(checksLabelOf({ captured: [saved, lost, lost] })).toBe('Captured (1 of 3)');
});
