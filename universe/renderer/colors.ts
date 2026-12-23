import type { Vec3 } from './types';

/** A colour as red, green, blue (0–255): the canvas needs numbers to put an alpha on. */
export type Rgb = Vec3;

/**
 * The colours the universe is drawn in, read from the design tokens so both themes work and no colour is written here.
 * (A star's colour is not here: it is worked out from its temperature, which is physics, not design.)
 */
export interface UniverseColors {
  /** Labels, the selection ring, a black hole's edge. */
  text: Rgb;
  secondary: Rgb;
  /** Dust. */
  muted: Rgb;
  /** The path a body came by; a black hole's lens. */
  accent: Rgb;
  /** The path a body is going by; an accretion ring; the glow of a hot body. */
  warning: Rgb;
  /** Where two bodies will meet. */
  error: Rgb;
  /** The pane itself: a black hole is a hole in it (dark theme). */
  bg: Rgb;
  /** Dark theme: glows add light. Light theme: nothing can add light to white, so bodies are drawn darker instead. */
  dark: boolean;
}

export const rgba = (c: Rgb, a: number): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** A colour pulled toward black (a star on a light page must be darker than its temperature says to be seen). */
export const darken = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

const RGB = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/;

let pixel: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour → numbers, by painting one pixel (for the forms a browser may return that are not rgb()). */
function viaCanvas(css: string): Rgb {
  if (pixel === undefined) {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    pixel = c.getContext('2d', { willReadFrequently: true });
  }
  if (!pixel) return [128, 128, 128];
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = css;
  pixel.fillRect(0, 0, 1, 1);
  const d = pixel.getImageData(0, 0, 1, 1).data;
  return [d[0] ?? 128, d[1] ?? 128, d[2] ?? 128];
}

function resolve(probe: HTMLElement, token: string): Rgb {
  probe.style.color = `var(${token})`;
  const css = getComputedStyle(probe).color;
  const m = RGB.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : viaCanvas(css);
}

/** Read the colours for the theme that is on screen now. Call again after a theme change. */
export function readUniverseColors(
  dark: boolean,
  root: HTMLElement = document.body
): UniverseColors {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.display = 'none';
  root.appendChild(probe);
  try {
    return {
      text: resolve(probe, '--color-text-primary'),
      secondary: resolve(probe, '--color-text-secondary'),
      muted: resolve(probe, '--color-text-muted'),
      accent: resolve(probe, '--color-accent'),
      warning: resolve(probe, '--color-warning'),
      error: resolve(probe, '--color-error'),
      bg: resolve(probe, '--color-bg-app'),
      dark
    };
  } finally {
    probe.remove();
  }
}
