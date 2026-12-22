import { describe, expect, it } from 'vitest';
import { EMPTY_MODIFIERS, isPrimaryModifier } from './editorContext';

describe('isPrimaryModifier', () => {
  it('recognises ctrl or meta without requiring both', () => {
    expect(isPrimaryModifier(EMPTY_MODIFIERS)).toBe(false);
    expect(isPrimaryModifier({ ...EMPTY_MODIFIERS, shift: true, alt: true })).toBe(false);
    expect(isPrimaryModifier({ ...EMPTY_MODIFIERS, ctrl: true })).toBe(true);
    expect(isPrimaryModifier({ ...EMPTY_MODIFIERS, meta: true })).toBe(true);
    expect(isPrimaryModifier({ ...EMPTY_MODIFIERS, ctrl: true, meta: true })).toBe(true);
  });
});
