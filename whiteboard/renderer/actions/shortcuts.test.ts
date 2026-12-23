import { describe, expect, it } from 'vitest';
import { createKeyInput } from '@ext/whiteboard/renderer/core/testContext';
import { formatShortcut, matchShortcut } from './shortcuts';

describe('matchShortcut and formatShortcut', () => {
  it('matches Mod, Shift, Ctrl, single keys and shifted digit codes', () => {
    expect(matchShortcut(createKeyInput({ key: 'z', modifiers: { ctrl: true } }), ['Mod+Z'])).toBe(
      true
    );
    expect(matchShortcut(createKeyInput({ key: 'z', modifiers: { meta: true } }), ['Mod+Z'])).toBe(
      true
    );
    expect(
      matchShortcut(createKeyInput({ key: 'z', modifiers: { ctrl: true, shift: true } }), ['Mod+Z'])
    ).toBe(false);
    expect(
      matchShortcut(createKeyInput({ key: 'Z', modifiers: { meta: true, shift: true } }), [
        'Mod+Shift+Z'
      ])
    ).toBe(true);
    expect(matchShortcut(createKeyInput({ key: 'y', modifiers: { ctrl: true } }), ['Ctrl+Y'])).toBe(
      true
    );

    // Shift+1 produces '!' on US keyboards with code Digit1
    expect(
      matchShortcut(createKeyInput({ key: '!', code: 'Digit1', modifiers: { shift: true } }), [
        'Shift+1'
      ])
    ).toBe(true);
    expect(
      matchShortcut(createKeyInput({ key: '0', code: 'Digit0', modifiers: { ctrl: true } }), [
        'Mod+0'
      ])
    ).toBe(true);

    // Single-letter tool shortcut ignores held Ctrl/Meta
    expect(matchShortcut(createKeyInput({ key: 'v' }), ['v'])).toBe(true);
    expect(matchShortcut(createKeyInput({ key: 'v', modifiers: { ctrl: true } }), ['v'])).toBe(
      false
    );

    // Bracket layer-order shortcuts match both direct keys and US shifted '{' / '}' with BracketLeft/Right
    expect(
      matchShortcut(createKeyInput({ key: '[', code: 'BracketLeft', modifiers: { ctrl: true } }), [
        'Mod+['
      ])
    ).toBe(true);
    expect(
      matchShortcut(
        createKeyInput({ key: '{', code: 'BracketLeft', modifiers: { ctrl: true, shift: true } }),
        ['Mod+Shift+[']
      )
    ).toBe(true);
    expect(
      matchShortcut(
        createKeyInput({ key: '}', code: 'BracketRight', modifiers: { meta: true, shift: true } }),
        ['Mod+Shift+]']
      )
    ).toBe(true);
  });

  it('formats shortcuts for display', () => {
    expect(formatShortcut('Mod+Z', false)).toBe('Ctrl+Z');
    expect(formatShortcut('Mod+Z', true)).toBe('Cmd+Z');
    expect(formatShortcut('v')).toBe('V');
  });
});
