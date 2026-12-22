// Host tier: the note colour tokens are defined in the host's src/styles/tokens.css.
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { NOTE_COLOR_IDS } from './noteColors';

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

function parseThemeNoteTokens(css: string, headerPattern: RegExp) {
  const startMatch = headerPattern.exec(css);
  expect(startMatch, `Missing theme block ${headerPattern}`).not.toBeNull();
  const start = startMatch!.index;
  const openBrace = css.indexOf('{', start);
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
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

describe('notebook colour tokens in tokens.css', () => {
  it('defines all 9 fg and bg tokens in both dark-dimmed and light themes with >= 4.5:1 WCAG AA contrast', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const dark = parseThemeNoteTokens(css, /:root,\s*:root\[data-theme='dark-dimmed'\]\s*\{/);
    const light = parseThemeNoteTokens(css, /:root\[data-theme='light'\]\s*\{/);

    for (const [themeName, tokens] of [
      ['dark-dimmed', dark],
      ['light', light]
    ] as const) {
      const appBg = tokens['--seed-bg'];
      const defaultText = tokens['--seed-fg'];
      expect(appBg, `${themeName} --seed-bg`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(defaultText, `${themeName} --seed-fg`).toMatch(/^#[0-9a-f]{6}$/i);

      for (const id of NOTE_COLOR_IDS) {
        const fg = tokens[`--color-note-fg-${id}`];
        const bg = tokens[`--color-note-bg-${id}`];
        expect(fg, `${themeName} --color-note-fg-${id}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(bg, `${themeName} --color-note-bg-${id}`).toMatch(/^#[0-9a-f]{6}$/i);

        expect(contrastRatio(fg, appBg), `${themeName} fg-${id} on app bg`).toBeGreaterThanOrEqual(
          4.5
        );
        expect(
          contrastRatio(defaultText, bg),
          `${themeName} default text on bg-${id}`
        ).toBeGreaterThanOrEqual(4.5);

        for (const bgId of NOTE_COLOR_IDS) {
          expect(
            contrastRatio(fg, tokens[`--color-note-bg-${bgId}`]),
            `${themeName} fg-${id} on bg-${bgId}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe('note links on coloured backgrounds', () => {
  it('keeps links inside coloured backgrounds readable (>= 4.5:1) in both themes', () => {
    const colorsCss = readFileSync(resolve(__dirname, 'notebookColors.css'), 'utf8');
    const tokensCss = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const dark = parseThemeNoteTokens(tokensCss, /:root,\s*:root\[data-theme='dark-dimmed'\]\s*\{/);
    const light = parseThemeNoteTokens(tokensCss, /:root\[data-theme='light'\]\s*\{/);

    expect(colorsCss).toMatch(
      /\[data-note-block-bg\]\s+a[\s\S]*?color:\s*var\(--color-note-fg-blue\)/
    );
    expect(colorsCss).toMatch(/\[data-note-bg\]\s+a[\s\S]*?color:\s*var\(--color-note-fg-blue\)/);

    const blockBgLinkIdx = colorsCss.indexOf('[data-note-block-bg] a');
    const inlineColorLinkIdx = colorsCss.indexOf('[data-note-color] a');
    expect(blockBgLinkIdx).toBeGreaterThan(-1);
    expect(inlineColorLinkIdx).toBeGreaterThan(blockBgLinkIdx);

    for (const [themeName, tokens] of [
      ['dark-dimmed', dark],
      ['light', light]
    ] as const) {
      const linkOnBg = tokens['--color-note-fg-blue'];
      for (const bgId of NOTE_COLOR_IDS) {
        expect(
          contrastRatio(linkOnBg, tokens[`--color-note-bg-${bgId}`]),
          `${themeName} link (--color-note-fg-blue) on bg-${bgId}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
