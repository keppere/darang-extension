import {
  NOTE_COLOR_IDS,
  isNoteColorId,
  type NoteColorId
} from '@ext/notebook/shared/notebookTypes';

export { NOTE_COLOR_IDS, isNoteColorId, type NoteColorId };

export interface NoteColorMeta {
  id: NoteColorId;
  label: string;
  fgVar: string;
  bgVar: string;
}

export const NOTE_COLORS: readonly NoteColorMeta[] = [
  { id: 'gray', label: 'Gray', fgVar: '--color-note-fg-gray', bgVar: '--color-note-bg-gray' },
  { id: 'brown', label: 'Brown', fgVar: '--color-note-fg-brown', bgVar: '--color-note-bg-brown' },
  {
    id: 'orange',
    label: 'Orange',
    fgVar: '--color-note-fg-orange',
    bgVar: '--color-note-bg-orange'
  },
  {
    id: 'yellow',
    label: 'Yellow',
    fgVar: '--color-note-fg-yellow',
    bgVar: '--color-note-bg-yellow'
  },
  { id: 'green', label: 'Green', fgVar: '--color-note-fg-green', bgVar: '--color-note-bg-green' },
  { id: 'blue', label: 'Blue', fgVar: '--color-note-fg-blue', bgVar: '--color-note-bg-blue' },
  {
    id: 'purple',
    label: 'Purple',
    fgVar: '--color-note-fg-purple',
    bgVar: '--color-note-bg-purple'
  },
  { id: 'pink', label: 'Pink', fgVar: '--color-note-fg-pink', bgVar: '--color-note-bg-pink' },
  { id: 'red', label: 'Red', fgVar: '--color-note-fg-red', bgVar: '--color-note-bg-red' }
];

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const IGNORED_KEYWORDS = new Set([
  'transparent',
  'inherit',
  'initial',
  'unset',
  'revert',
  'currentcolor',
  'none'
]);

const NAMED_CSS_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  red: [255, 0, 0],
  crimson: [220, 20, 60],
  darkred: [139, 0, 0],
  firebrick: [178, 34, 34],
  maroon: [128, 0, 0],
  tomato: [255, 99, 71],
  salmon: [250, 128, 114],
  coral: [255, 127, 80],
  orange: [255, 165, 0],
  darkorange: [255, 140, 0],
  orangered: [255, 69, 0],
  brown: [139, 69, 19],
  saddlebrown: [139, 69, 19],
  sienna: [160, 82, 45],
  chocolate: [210, 105, 30],
  peru: [205, 133, 63],
  tan: [210, 180, 140],
  yellow: [255, 255, 0],
  gold: [255, 215, 0],
  khaki: [240, 230, 140],
  olive: [128, 128, 0],
  green: [0, 128, 0],
  lime: [0, 255, 0],
  limegreen: [50, 205, 50],
  forestgreen: [34, 139, 34],
  seagreen: [46, 139, 87],
  mediumseagreen: [60, 179, 113],
  darkgreen: [0, 100, 0],
  teal: [0, 128, 128],
  cyan: [0, 255, 255],
  aqua: [0, 255, 255],
  blue: [0, 0, 255],
  royalblue: [65, 105, 225],
  dodgerblue: [30, 144, 255],
  steelblue: [70, 130, 180],
  skyblue: [135, 206, 235],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  indigo: [75, 0, 130],
  purple: [128, 0, 128],
  violet: [238, 130, 238],
  plum: [221, 160, 221],
  rebeccapurple: [102, 51, 153],
  slateblue: [106, 90, 205],
  pink: [255, 192, 203],
  hotpink: [255, 105, 180],
  deeppink: [255, 20, 147],
  magenta: [255, 0, 255],
  fuchsia: [255, 0, 255]
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampAlpha(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function parseHexColor(trimmed: string): RgbaColor | null {
  if (!trimmed.startsWith('#')) return null;
  const hex = trimmed.slice(1);
  if (/^[0-9a-f]{3}$/i.test(hex) || /^[0-9a-f]{4}$/i.test(hex)) {
    const r = parseInt(hex[0] + hex[0], 16);
    const g = parseInt(hex[1] + hex[1], 16);
    const b = parseInt(hex[2] + hex[2], 16);
    const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (/^[0-9a-f]{6}$/i.test(hex) || /^[0-9a-f]{8}$/i.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return null;
}

function parseRgbChannel(token: string): number | null {
  const clean = token.trim();
  if (clean.endsWith('%')) {
    const pct = Number(clean.slice(0, -1));
    return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : null;
  }
  const num = Number(clean);
  return Number.isFinite(num) ? clampByte(num) : null;
}

function parseAlphaToken(token: string | undefined): number | null {
  if (token === undefined) return 1;
  const clean = token.trim();
  if (clean.endsWith('%')) {
    const pct = Number(clean.slice(0, -1));
    return Number.isFinite(pct) ? clampAlpha(pct / 100) : null;
  }
  const num = Number(clean);
  return Number.isFinite(num) ? clampAlpha(num) : null;
}

function parseRgbFunction(trimmed: string): RgbaColor | null {
  const match = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (!match) return null;
  const body = match[1].trim();
  let channels: string[];
  let alphaPart: string | undefined;

  if (body.includes(',')) {
    const parts = body.split(',').map(p => p.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    channels = parts.slice(0, 3);
    alphaPart = parts[3];
  } else {
    const [rgbPart, slashAlpha] = body.split('/').map(p => p.trim());
    channels = rgbPart.split(/\s+/);
    if (channels.length !== 3) return null;
    alphaPart = slashAlpha;
  }

  const r = parseRgbChannel(channels[0]);
  const g = parseRgbChannel(channels[1]);
  const b = parseRgbChannel(channels[2]);
  const a = parseAlphaToken(alphaPart);
  if (r === null || g === null || b === null || a === null) return null;
  return { r, g, b, a };
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const s = Math.max(0, Math.min(1, sPct / 100));
  const l = Math.max(0, Math.min(1, lPct / 100));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;

  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (h < 60) [rp, gp, bp] = [c, x, 0];
  else if (h < 120) [rp, gp, bp] = [x, c, 0];
  else if (h < 180) [rp, gp, bp] = [0, c, x];
  else if (h < 240) [rp, gp, bp] = [0, x, c];
  else if (h < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  return [clampByte((rp + m) * 255), clampByte((gp + m) * 255), clampByte((bp + m) * 255)];
}

function parseHslFunction(trimmed: string): RgbaColor | null {
  const match = /^hsla?\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (!match) return null;
  const body = match[1].trim();
  let parts: string[];
  let alphaPart: string | undefined;

  if (body.includes(',')) {
    const commaParts = body.split(',').map(p => p.trim());
    if (commaParts.length !== 3 && commaParts.length !== 4) return null;
    parts = commaParts.slice(0, 3);
    alphaPart = commaParts[3];
  } else {
    const [hslPart, slashAlpha] = body.split('/').map(p => p.trim());
    parts = hslPart.split(/\s+/);
    if (parts.length !== 3) return null;
    alphaPart = slashAlpha;
  }

  const hStr = parts[0].replace(/deg$/i, '');
  const sStr = parts[1].endsWith('%') ? parts[1].slice(0, -1) : parts[1];
  const lStr = parts[2].endsWith('%') ? parts[2].slice(0, -1) : parts[2];
  const h = Number(hStr);
  const s = Number(sStr);
  const l = Number(lStr);
  const a = parseAlphaToken(alphaPart);
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l) || a === null) return null;

  const [r, g, b] = hslToRgb(h, s, l);
  return { r, g, b, a };
}

function parseCssColor(raw: string): RgbaColor | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || IGNORED_KEYWORDS.has(trimmed)) return null;

  const named = NAMED_CSS_COLORS[trimmed];
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 };

  return parseHexColor(trimmed) ?? parseRgbFunction(trimmed) ?? parseHslFunction(trimmed);
}

function rgbToHsl(
  r: number,
  g: number,
  b: number
): {
  hue: number;
  saturation: number;
  lightness: number;
} {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const lightness = (max + min) / 2;

  if (delta === 0) return { hue: 0, saturation: 0, lightness };

  let hue: number;
  if (max === rn) hue = 60 * (((gn - bn) / delta) % 6);
  else if (max === gn) hue = 60 * ((bn - rn) / delta + 2);
  else hue = 60 * ((rn - gn) / delta + 4);

  const saturation = delta / (1 - Math.abs(2 * lightness - 1) || 1);
  return { hue: (hue + 360) % 360, saturation, lightness };
}

/**
 * Map an arbitrary external CSS colour (`#hex`, `rgb()`, `rgba()`, `hsl()`, named CSS colour)
 * to the nearest closed `NoteColorId`, returning `null` for transparent, near-black, or
 * near-white colours so normal web page pastes do not paint every block.
 */
export function resolveNoteColorFromCss(raw: string | null | undefined): NoteColorId | null {
  if (typeof raw !== 'string') return null;
  const parsed = parseCssColor(raw);
  if (!parsed || parsed.a < 0.05) return null;

  const channelSpread =
    Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b);
  const { hue, saturation, lightness } = rgbToHsl(parsed.r, parsed.g, parsed.b);

  if (lightness <= 0.14 || lightness >= 0.96) return null;

  // Neutrals and near-neutral grays inflate HSL saturation near black/white, so gate chromatic
  // mapping on absolute RGB channel spread as well as saturation.
  const isNeutral = channelSpread < 28 || saturation < 0.28;
  if (isNeutral) {
    if (lightness <= 0.27 || lightness >= 0.88) return null;
    return 'gray';
  }

  // Distinguish browns (dark or muted warm earth tones) from oranges/reds.
  if (
    (hue >= 10 && hue < 42 && lightness < 0.44) ||
    (hue >= 10 && hue < 45 && saturation < 0.45 && lightness < 0.78)
  ) {
    return 'brown';
  }

  if (hue >= 345 && lightness >= 0.72) return 'pink';
  if (hue < 16 || hue >= 345) return 'red';
  if (hue < 42) return 'orange';
  if (hue < 72) return 'yellow';
  if (hue < 168) return 'green';
  if (hue < 255) return 'blue';
  if (hue < 305) return 'purple';
  return 'pink';
}
