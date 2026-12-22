import { STROKE_COLOR_IDS } from '@ext/whiteboard/shared/format';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

function relativeLuminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseWhiteboardBlock(css: string, headerPattern: RegExp): Record<string, string> {
  const match = headerPattern.exec(css);
  expect(match, `Missing whiteboard token block ${headerPattern}`).not.toBeNull();
  const openBrace = css.indexOf('{', match!.index);
  let depth = 0;
  let end = openBrace;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const block = css.slice(openBrace, end + 1);
  const tokens: Record<string, string> = {};
  for (const m of block.matchAll(/(--color-wb-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

describe('whiteboard colour tokens in tokens.css', () => {
  it('defines stroke, fill, canvas-bg, selection, and snap-guide tokens with WCAG contrast in both themes', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const dark = parseWhiteboardBlock(
      css,
      /:root,\s*:root\[data-theme='dark-dimmed'\],\s*\[data-wb-theme='dark-dimmed'\]\s*\{/
    );
    const light = parseWhiteboardBlock(
      css,
      /:root\[data-theme='light'\],\s*\[data-wb-theme='light'\]\s*\{/
    );

    for (const [themeName, tokens] of [
      ['dark-dimmed', dark],
      ['light', light]
    ] as const) {
      const canvasBg = tokens['--color-wb-canvas-bg'];
      const selection = tokens['--color-wb-selection'];
      const snapGuide = tokens['--color-wb-snap-guide'];

      expect(canvasBg, `${themeName} --color-wb-canvas-bg`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(selection, `${themeName} --color-wb-selection`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(snapGuide, `${themeName} --color-wb-snap-guide`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(tokens['--color-wb-selection-fill'], `${themeName} selection-fill`).toBeTruthy();

      expect(
        contrastRatio(selection, canvasBg),
        `${themeName} selection on canvas`
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(snapGuide, canvasBg),
        `${themeName} snap-guide on canvas`
      ).toBeGreaterThanOrEqual(3);

      const defaultStroke = tokens['--color-wb-stroke-default'];
      expect(defaultStroke, `${themeName} default stroke`).toMatch(/^#[0-9a-f]{6}$/i);

      for (const id of STROKE_COLOR_IDS) {
        const stroke = tokens[`--color-wb-stroke-${id}`];
        const fill = tokens[`--color-wb-fill-${id}`];

        expect(stroke, `${themeName} --color-wb-stroke-${id}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(fill, `${themeName} --color-wb-fill-${id}`).toMatch(/^#[0-9a-f]{6}$/i);

        expect(
          contrastRatio(stroke, canvasBg),
          `${themeName} stroke-${id} on canvas-bg`
        ).toBeGreaterThanOrEqual(3);

        expect(
          contrastRatio(defaultStroke, fill),
          `${themeName} default text stroke on fill-${id}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
