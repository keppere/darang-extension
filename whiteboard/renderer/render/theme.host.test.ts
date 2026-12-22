// @vitest-environment happy-dom
import { FILL_COLOR_IDS, STROKE_COLOR_IDS } from '@ext/whiteboard/shared/format';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getActiveWhiteboardTheme,
  getWhiteboardPalette,
  invalidateWhiteboardPaletteCache,
  resolveWhiteboardPalette,
  subscribeWhiteboardThemeChange
} from './theme';

function installThemeStyle(): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = `
    :root, :root[data-theme='dark-dimmed'], [data-wb-theme='dark-dimmed'] {
      --color-wb-canvas-bg: rgb(34, 39, 46);
      --color-wb-selection: rgb(83, 155, 245);
      --color-wb-selection-fill: color-mix(in srgb, #539bf5 14%, transparent);
      --color-wb-snap-guide: rgb(244, 112, 103);
      --color-wb-stroke-default: rgb(205, 217, 229);
      --color-wb-stroke-gray: rgb(158, 168, 179);
      --color-wb-stroke-brown: rgb(210, 161, 137);
      --color-wb-stroke-orange: rgb(243, 159, 89);
      --color-wb-stroke-yellow: rgb(227, 189, 79);
      --color-wb-stroke-green: rgb(110, 200, 114);
      --color-wb-stroke-blue: rgb(108, 182, 255);
      --color-wb-stroke-purple: rgb(197, 156, 248);
      --color-wb-stroke-pink: rgb(240, 140, 193);
      --color-wb-stroke-red: rgb(246, 133, 125);
      --color-wb-fill-default: rgb(48, 54, 64);
      --color-wb-fill-gray: rgb(55, 62, 71);
      --color-wb-fill-brown: rgb(69, 52, 44);
      --color-wb-fill-orange: rgb(74, 52, 32);
      --color-wb-fill-yellow: rgb(69, 60, 30);
      --color-wb-fill-green: rgb(36, 64, 43);
      --color-wb-fill-blue: rgb(35, 56, 82);
      --color-wb-fill-purple: rgb(57, 44, 82);
      --color-wb-fill-pink: rgb(74, 41, 63);
      --color-wb-fill-red: rgb(76, 39, 43);
    }
    :root[data-theme='light'], [data-wb-theme='light'] {
      --color-wb-canvas-bg: rgb(255, 255, 255);
      --color-wb-selection: rgb(3, 105, 161);
      --color-wb-selection-fill: color-mix(in srgb, #0369a1 12%, transparent);
      --color-wb-snap-guide: rgb(220, 38, 38);
      --color-wb-stroke-default: rgb(17, 24, 39);
      --color-wb-stroke-gray: rgb(75, 85, 99);
      --color-wb-stroke-brown: rgb(124, 68, 39);
      --color-wb-stroke-orange: rgb(194, 65, 12);
      --color-wb-stroke-yellow: rgb(146, 96, 0);
      --color-wb-stroke-green: rgb(21, 128, 61);
      --color-wb-stroke-blue: rgb(29, 78, 216);
      --color-wb-stroke-purple: rgb(126, 34, 206);
      --color-wb-stroke-pink: rgb(190, 24, 93);
      --color-wb-stroke-red: rgb(220, 38, 38);
      --color-wb-fill-default: rgb(243, 244, 246);
      --color-wb-fill-gray: rgb(209, 213, 219);
      --color-wb-fill-brown: rgb(231, 211, 200);
      --color-wb-fill-orange: rgb(254, 215, 170);
      --color-wb-fill-yellow: rgb(254, 240, 138);
      --color-wb-fill-green: rgb(187, 247, 208);
      --color-wb-fill-blue: rgb(191, 219, 254);
      --color-wb-fill-purple: rgb(221, 214, 254);
      --color-wb-fill-pink: rgb(251, 207, 232);
      --color-wb-fill-red: rgb(254, 202, 202);
    }
  `;
  document.head.appendChild(style);
  return style;
}

afterEach(() => {
  invalidateWhiteboardPaletteCache();
  document.documentElement.removeAttribute('data-theme');
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('whiteboard render theme palette', () => {
  it('resolves active and non-active theme palettes without mutating document data-theme', () => {
    installThemeStyle();
    document.documentElement.setAttribute('data-theme', 'dark-dimmed');
    expect(getActiveWhiteboardTheme()).toBe('dark-dimmed');

    const dark = resolveWhiteboardPalette();
    expect(dark.theme).toBe('dark-dimmed');
    expect(dark.canvasBg).toBe('rgb(34, 39, 46)');
    expect(dark.fill.transparent).toBe('transparent');
    for (const id of STROKE_COLOR_IDS) {
      expect(dark.stroke[id]).toMatch(/^rgb\(/);
    }
    for (const id of FILL_COLOR_IDS) {
      if (id !== 'transparent') {
        expect(dark.fill[id]).toMatch(/^rgb\(/);
      }
    }

    // Resolve non-active light theme (for PNG export)
    const light = resolveWhiteboardPalette('light');
    expect(light.theme).toBe('light');
    expect(light.canvasBg).toBe('rgb(255, 255, 255)');
    expect(light.stroke.default).toBe('rgb(17, 24, 39)');
    // Active theme must remain untouched
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark-dimmed');
  });

  it('caches palette per theme until invalidated or data-theme changes', async () => {
    const style = installThemeStyle();
    document.documentElement.setAttribute('data-theme', 'dark-dimmed');

    const first = getWhiteboardPalette();
    const second = getWhiteboardPalette();
    expect(second).toBe(first);

    // Non-active theme is cached separately
    const lightFirst = getWhiteboardPalette('light');
    expect(lightFirst).not.toBe(first);
    expect(getWhiteboardPalette('light')).toBe(lightFirst);

    const onThemeChange = vi.fn();
    const unsubscribe = subscribeWhiteboardThemeChange(onThemeChange);

    document.documentElement.setAttribute('data-theme', 'light');
    await Promise.resolve();

    expect(onThemeChange).toHaveBeenCalledWith('light');
    const afterChange = getWhiteboardPalette();
    expect(afterChange.theme).toBe('light');
    expect(afterChange).not.toBe(lightFirst);

    unsubscribe();
    style.remove();
  });

  it('defaults to dark-dimmed when data-theme is unset', () => {
    installThemeStyle();
    document.documentElement.removeAttribute('data-theme');
    expect(getActiveWhiteboardTheme()).toBe('dark-dimmed');

    const palette = resolveWhiteboardPalette();
    expect(palette.theme).toBe('dark-dimmed');
    expect(palette.canvasBg).toBe('rgb(34, 39, 46)');
  });
});
