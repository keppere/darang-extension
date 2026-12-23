import { resolveThemeColors } from '@host/renderer/themeColors';
import {
  STROKE_COLOR_IDS,
  type FillColorId,
  type StrokeColorId
} from '@ext/whiteboard/shared/format';

export type WhiteboardThemeId = 'dark-dimmed' | 'light';

export interface WhiteboardPalette {
  theme: WhiteboardThemeId;
  canvasBg: string;
  selection: string;
  selectionFill: string;
  snapGuide: string;
  stroke: Record<StrokeColorId, string>;
  fill: Record<FillColorId, string>;
}

const paletteCache = new Map<WhiteboardThemeId, WhiteboardPalette>();

/** Return the currently active app theme id (`dark-dimmed` or `light`). */
export function getActiveWhiteboardTheme(): WhiteboardThemeId {
  if (typeof document === 'undefined') return 'dark-dimmed';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark-dimmed';
}

function buildTokenTemplate(theme: WhiteboardThemeId): WhiteboardPalette {
  const stroke = {} as Record<StrokeColorId, string>;
  for (const id of STROKE_COLOR_IDS) {
    stroke[id] = `var(--color-wb-stroke-${id})`;
  }

  const fill = { transparent: 'transparent' } as Record<FillColorId, string>;
  for (const id of STROKE_COLOR_IDS) {
    fill[id] = `var(--color-wb-fill-${id})`;
  }

  return {
    theme,
    canvasBg: 'var(--color-wb-canvas-bg)',
    selection: 'var(--color-wb-selection)',
    selectionFill: 'var(--color-wb-selection-fill)',
    snapGuide: 'var(--color-wb-snap-guide)',
    stroke,
    fill
  };
}

/**
 * Resolve all whiteboard colour tokens for `theme` (defaults to the active theme)
 * into concrete `rgb(...)` / `rgba(...)` strings accepted by Canvas 2D and roughjs.
 *
 * When `theme` differs from the active document theme, resolution runs against a
 * temporary `[data-wb-theme="..."]` element so PNG export never mutates `:root`.
 */
export function resolveWhiteboardPalette(theme?: WhiteboardThemeId): WhiteboardPalette {
  const active = getActiveWhiteboardTheme();
  const target = theme ?? active;
  const template = buildTokenTemplate(target);

  if (typeof document === 'undefined') {
    return template;
  }

  if (target === active) {
    return resolveThemeColors(template, document.documentElement);
  }

  const scope = document.createElement('span');
  scope.setAttribute('data-wb-theme', target);
  scope.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
  document.body.appendChild(scope);
  try {
    return resolveThemeColors(template, scope);
  } finally {
    scope.remove();
  }
}

/**
 * Return the cached resolved palette for `theme` (defaults to the active theme),
 * resolving CSS tokens at most once per theme until invalidated.
 */
export function getWhiteboardPalette(theme?: WhiteboardThemeId): WhiteboardPalette {
  const target = theme ?? getActiveWhiteboardTheme();
  const cached = paletteCache.get(target);
  if (cached) return cached;

  const resolved = resolveWhiteboardPalette(target);
  paletteCache.set(target, resolved);
  return resolved;
}

/** Clear cached palettes (called on theme change or in tests). */
export function invalidateWhiteboardPaletteCache(): void {
  paletteCache.clear();
}

/**
 * Subscribe to document theme changes (`data-theme` on `<html>`).
 * Invalidates the cached palettes before invoking `listener`.
 */
export function subscribeWhiteboardThemeChange(
  listener: (theme: WhiteboardThemeId) => void
): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {};
  }

  let current = getActiveWhiteboardTheme();
  const observer = new MutationObserver(() => {
    const next = getActiveWhiteboardTheme();
    if (next === current) return;
    current = next;
    invalidateWhiteboardPaletteCache();
    listener(next);
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });

  return () => observer.disconnect();
}
