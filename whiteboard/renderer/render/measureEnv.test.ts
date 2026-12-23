// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildCanvasFont, createCanvasMeasureEnv } from './measureEnv';

describe('createCanvasMeasureEnv', () => {
  it('measures unwrapped and wrapped text deterministically using injected width measurer', () => {
    const env = createCanvasMeasureEnv((_font, text) => text.length * 10);

    const unwrapped = env.measureText({
      text: 'Hello\nWorld',
      font: 'normal',
      fontSize: 16,
      lineHeight: 1.5
    });
    expect(unwrapped.lines).toEqual([
      { text: 'Hello', width: 50 },
      { text: 'World', width: 50 }
    ]);
    expect(unwrapped.width).toBe(50);
    expect(unwrapped.height).toBe(48);

    const wrapped = env.measureText({
      text: 'Alpha Beta Gamma',
      font: 'hand',
      fontSize: 16,
      lineHeight: 1.2,
      maxWidth: 100
    });
    expect(wrapped.lines.map(l => l.text)).toEqual(['Alpha Beta', 'Gamma']);
    expect(wrapped.width).toBe(100);
    expect(wrapped.height).toBeCloseTo(38.4, 6);
  });

  it('breaks overly long words and preserves blank lines', () => {
    const env = createCanvasMeasureEnv((_font, text) => text.length * 10);
    const res = env.measureText({
      text: 'ABCDEF\n\nXY',
      font: 'normal',
      fontSize: 10,
      lineHeight: 1,
      maxWidth: 25
    });
    expect(res.lines.map(l => l.text)).toEqual(['AB', 'CD', 'EF', '', 'XY']);
  });

  it('builds canvas font specs for normal and hand fonts', () => {
    expect(buildCanvasFont('hand', 18)).toContain('Excalifont');
    expect(buildCanvasFont('normal', 14)).toMatch(/^14px /);
  });

  it('preserves leading and trailing whitespace and wraps grapheme clusters without splitting pairs', () => {
    const env = createCanvasMeasureEnv((_font, text) => Array.from(text).length * 10);

    const indented = env.measureText({
      text: '   hi ',
      font: 'normal',
      fontSize: 12,
      lineHeight: 1.2,
      maxWidth: 100
    });
    expect(indented.lines.map(l => l.text)).toEqual(['   hi ']);

    const emojiWrapped = env.measureText({
      text: '😀😁',
      font: 'normal',
      fontSize: 12,
      lineHeight: 1.2,
      maxWidth: 15
    });
    expect(emojiWrapped.lines.map(l => l.text)).toEqual(['😀', '😁']);
  });
});
