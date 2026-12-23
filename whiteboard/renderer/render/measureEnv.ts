import type { TextFont } from '@ext/whiteboard/shared/format';
import type { MeasureEnv, TextMeasureInput } from '@ext/whiteboard/renderer/core/drawOps';
import { createTextMeasureEnv } from '@ext/whiteboard/renderer/core/textLayout';
import { UI_FONT_FALLBACK_STACK, getHandwrittenFontFamily } from './font';

/** Resolve CSS font-family stack for `'hand'` or `'normal'` whiteboard text. */
export function getWhiteboardFontFamily(font: TextFont): string {
  if (font === 'hand') {
    return getHandwrittenFontFamily();
  }
  if (typeof document !== 'undefined') {
    const uiFont = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim();
    if (uiFont) {
      return uiFont;
    }
  }
  return UI_FONT_FALLBACK_STACK;
}

/** Build a CSS/Canvas 2D font descriptor string for whiteboard text. */
export function buildCanvasFont(font: TextFont, fontSize: number): string {
  return `${fontSize}px ${getWhiteboardFontFamily(font)}`;
}

function createTextMeasurer(): ((fontSpec: string, text: string) => number) | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.measureText !== 'function') return null;
  return (fontSpec: string, text: string) => {
    ctx.font = fontSpec;
    return ctx.measureText(text).width;
  };
}

/**
 * Create a Canvas 2D-backed `MeasureEnv` using `core/textLayout`'s grapheme- and CJK-aware
 * wrapping rules (falling back to deterministic character widths when Canvas 2D is unavailable).
 */
export function createCanvasMeasureEnv(
  measureOverride?: (fontSpec: string, text: string) => number
): MeasureEnv {
  let cachedMeasurer: ((fontSpec: string, text: string) => number) | null | undefined =
    measureOverride;

  const getMeasurer = (): ((fontSpec: string, text: string) => number) | null => {
    if (cachedMeasurer === undefined) {
      cachedMeasurer = createTextMeasurer();
    }
    return cachedMeasurer;
  };

  let activeFontSpec = '';

  const textEnv = createTextMeasureEnv((text, font, fontSize) => {
    const measurer = getMeasurer();
    if (!measurer) return text.length * fontSize * 0.58;
    return measurer(activeFontSpec || buildCanvasFont(font, fontSize), text);
  });

  return {
    measureText(input: TextMeasureInput) {
      activeFontSpec = buildCanvasFont(input.font, input.fontSize);
      return textEnv.measureText(input);
    }
  };
}
