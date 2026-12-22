import { describe, expect, it } from 'vitest';
import { resolveNoteColorFromCss } from './noteColors';

describe('resolveNoteColorFromCss', () => {
  it('ignores empty, keyword, transparent, near-black, and near-white values', () => {
    for (const ignored of [
      undefined,
      null,
      '',
      '   ',
      'transparent',
      'inherit',
      'initial',
      'unset',
      'currentColor',
      'none',
      'rgba(255, 0, 0, 0)',
      'rgba(255, 0, 0, 0.02)',
      '#00000000',
      '#000',
      '#111827',
      '#22272e',
      'rgb(12, 12, 12)',
      '#fff',
      '#ffffff',
      '#f3f4f6',
      'rgb(250, 250, 250)',
      'black',
      'white',
      '#374151',
      '#1f2937',
      '#e2e8f0',
      '#333333',
      '#334155'
    ]) {
      expect(resolveNoteColorFromCss(ignored), String(ignored)).toBeNull();
    }
    expect(resolveNoteColorFromCss('#adbac7')).toBe('gray');
    expect(resolveNoteColorFromCss('#94a3b8')).toBe('gray');
  });

  it('maps hex, rgb, rgba, hsl, and named CSS colours to the nearest NoteColorId', () => {
    expect(resolveNoteColorFromCss('gray')).toBe('gray');
    expect(resolveNoteColorFromCss('#6b7280')).toBe('gray');
    expect(resolveNoteColorFromCss('brown')).toBe('brown');
    expect(resolveNoteColorFromCss('#8b4513')).toBe('brown');
    expect(resolveNoteColorFromCss('orange')).toBe('orange');
    expect(resolveNoteColorFromCss('#f97316')).toBe('orange');
    expect(resolveNoteColorFromCss('yellow')).toBe('yellow');
    expect(resolveNoteColorFromCss('#fef08a')).toBe('yellow');
    expect(resolveNoteColorFromCss('green')).toBe('green');
    expect(resolveNoteColorFromCss('rgb(34, 197, 94)')).toBe('green');
    expect(resolveNoteColorFromCss('blue')).toBe('blue');
    expect(resolveNoteColorFromCss('rgb(59 130 246 / 0.8)')).toBe('blue');
    expect(resolveNoteColorFromCss('purple')).toBe('purple');
    expect(resolveNoteColorFromCss('hsl(270, 70%, 60%)')).toBe('purple');
    expect(resolveNoteColorFromCss('pink')).toBe('pink');
    expect(resolveNoteColorFromCss('#ec4899')).toBe('pink');
    expect(resolveNoteColorFromCss('red')).toBe('red');
    expect(resolveNoteColorFromCss('rgba(220, 38, 38, 0.9)')).toBe('red');
  });
});
