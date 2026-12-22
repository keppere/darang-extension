import { isRecord } from '@shared/utils/guards';
import {
  ARROWHEADS,
  CORNER_STYLES,
  DEFAULT_ELEMENT_STYLE,
  FILL_STYLES,
  LINEAR_PATH_TYPES,
  ROUGHNESS_LEVELS,
  STROKE_STYLES,
  TEXT_ALIGNS,
  TEXT_FONTS,
  TEXT_VERTICAL_ALIGNS,
  isFillColorId,
  isStrokeColorId,
  type Arrowhead,
  type ElementStyle,
  type LinearPathType,
  type TextAlign,
  type TextFont,
  type TextVerticalAlign
} from '@ext/whiteboard/shared/format';

export const STYLE_DEFAULTS_STORAGE_KEY = 'darang:whiteboard:style-defaults';

export interface ExtraStyleDefaults {
  font: TextFont;
  fontSize: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  pathType: LinearPathType;
  startHead: Arrowhead;
  endHead: Arrowhead;
}

export interface StoredStyleDefaults {
  style: ElementStyle;
  extra: ExtraStyleDefaults;
}

export const INITIAL_EXTRA_STYLE_DEFAULTS: ExtraStyleDefaults = {
  font: 'hand',
  fontSize: 20,
  align: 'left',
  verticalAlign: 'top',
  pathType: 'curved',
  startHead: 'none',
  endHead: 'arrow'
};

export function createInitialStyleDefaults(): StoredStyleDefaults {
  return {
    style: { ...DEFAULT_ELEMENT_STYLE },
    extra: { ...INITIAL_EXTRA_STYLE_DEFAULTS }
  };
}

function isInList<T>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

function parsePositiveFinite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Validate an untrusted parsed value into safe style defaults, falling back field-by-field. */
export function sanitizeStyleDefaults(raw: unknown): StoredStyleDefaults {
  const defaults = createInitialStyleDefaults();
  if (!isRecord(raw)) return defaults;

  const rawStyle = isRecord(raw.style) ? raw.style : raw;
  const rawExtra = isRecord(raw.extra) ? raw.extra : raw;

  return {
    style: {
      stroke: isStrokeColorId(rawStyle.stroke) ? rawStyle.stroke : defaults.style.stroke,
      fill: isFillColorId(rawStyle.fill) ? rawStyle.fill : defaults.style.fill,
      fillStyle: isInList(FILL_STYLES, rawStyle.fillStyle)
        ? rawStyle.fillStyle
        : defaults.style.fillStyle,
      strokeWidth: parsePositiveFinite(rawStyle.strokeWidth, defaults.style.strokeWidth),
      strokeStyle: isInList(STROKE_STYLES, rawStyle.strokeStyle)
        ? rawStyle.strokeStyle
        : defaults.style.strokeStyle,
      roughness: isInList(ROUGHNESS_LEVELS, rawStyle.roughness)
        ? rawStyle.roughness
        : defaults.style.roughness,
      corners: isInList(CORNER_STYLES, rawStyle.corners) ? rawStyle.corners : defaults.style.corners
    },
    extra: {
      font: isInList(TEXT_FONTS, rawExtra.font) ? rawExtra.font : defaults.extra.font,
      fontSize: parsePositiveFinite(rawExtra.fontSize, defaults.extra.fontSize),
      align: isInList(TEXT_ALIGNS, rawExtra.align) ? rawExtra.align : defaults.extra.align,
      verticalAlign: isInList(TEXT_VERTICAL_ALIGNS, rawExtra.verticalAlign)
        ? rawExtra.verticalAlign
        : defaults.extra.verticalAlign,
      pathType: isInList(LINEAR_PATH_TYPES, rawExtra.pathType)
        ? rawExtra.pathType
        : defaults.extra.pathType,
      startHead: isInList(ARROWHEADS, rawExtra.startHead)
        ? rawExtra.startHead
        : defaults.extra.startHead,
      endHead: isInList(ARROWHEADS, rawExtra.endHead) ? rawExtra.endHead : defaults.extra.endHead
    }
  };
}

/** Read remembered style defaults from `localStorage` safely, falling back to Sketch + handwritten font. */
export function loadStoredStyleDefaults(): StoredStyleDefaults {
  try {
    if (typeof localStorage === 'undefined') {
      return createInitialStyleDefaults();
    }
    const raw = localStorage.getItem(STYLE_DEFAULTS_STORAGE_KEY);
    if (!raw) return createInitialStyleDefaults();
    return sanitizeStyleDefaults(JSON.parse(raw));
  } catch {
    return createInitialStyleDefaults();
  }
}

/** Persist style defaults to `localStorage` safely (no-op if storage is unavailable). */
export function saveStoredStyleDefaults(defaults: StoredStyleDefaults): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STYLE_DEFAULTS_STORAGE_KEY, JSON.stringify(defaults));
  } catch {
    // Storage may be disabled or full in sandboxed/private contexts.
  }
}
