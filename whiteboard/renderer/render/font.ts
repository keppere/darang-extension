import './fonts/excalifont.css';

export const HANDWRITTEN_FONT_FAMILY = 'Excalifont';

/** Fallback UI font stack matching `--font-ui` in `tokens.css`. */
export const UI_FONT_FALLBACK_STACK =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

type FontLoadedListener = () => void;

const listeners = new Set<FontLoadedListener>();
const loadedSamples = new Set<string>();
const pendingSamples = new Map<string, Promise<void>>();
let defaultLoadPromise: Promise<void> | null = null;
let loaded = false;
let loadingDoneBound = false;

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

function handleLoadingDone(event: Event): void {
  const fontFaces = (event as FontFaceSetLoadEvent).fontfaces ?? [];
  const hasExcalifont = fontFaces.some(face => face.family.includes(HANDWRITTEN_FONT_FAMILY));
  if (hasExcalifont) {
    loaded = true;
    notifyListeners();
  }
}

function bindLoadingDone(): void {
  if (loadingDoneBound || typeof document === 'undefined' || !document.fonts?.addEventListener) {
    return;
  }
  loadingDoneBound = true;
  document.fonts.addEventListener('loadingdone', handleLoadingDone);
}

/** Return the CSS font-family string for the handwritten font with UI fallback. */
export function getHandwrittenFontFamily(): string {
  if (typeof document !== 'undefined') {
    const uiFont = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim();
    if (uiFont) {
      return `'${HANDWRITTEN_FONT_FAMILY}', ${uiFont}`;
    }
  }
  return `'${HANDWRITTEN_FONT_FAMILY}', ${UI_FONT_FALLBACK_STACK}`;
}

/** Whether the handwritten font has finished its initial load. */
export function isHandwrittenFontLoaded(): boolean {
  return loaded;
}

/**
 * Trigger lazy loading of the bundled Excalifont faces and resolve once ready.
 * Pass `sampleText` (e.g. a board's text before PNG export) to ensure every
 * `unicode-range` subset needed by that text is loaded.
 */
export function loadHandwrittenFont(sampleText?: string): Promise<void> {
  const hasSample = sampleText !== undefined && sampleText.length > 0;
  if (!hasSample && loaded) return Promise.resolve();
  if (!hasSample && defaultLoadPromise) return defaultLoadPromise;
  if (hasSample && loadedSamples.has(sampleText)) return Promise.resolve();
  if (hasSample) {
    const pending = pendingSamples.get(sampleText);
    if (pending) return pending;
  }

  if (typeof document === 'undefined' || !document.fonts?.load) {
    loaded = true;
    if (hasSample) loadedSamples.add(sampleText);
    return Promise.resolve();
  }

  bindLoadingDone();

  const fontSpec = `16px "${HANDWRITTEN_FONT_FAMILY}"`;
  const request = hasSample
    ? document.fonts.load(fontSpec, sampleText)
    : document.fonts.load(fontSpec);

  const tracked = request
    .then(faces => {
      const wasLoaded = loaded;
      loaded = true;
      if (hasSample) {
        loadedSamples.add(sampleText);
        pendingSamples.delete(sampleText);
      }
      if (!wasLoaded || (hasSample && Array.isArray(faces) && faces.length > 0)) {
        notifyListeners();
      }
    })
    .catch(() => {
      // Allow retry if a load fails unexpectedly; fallback UI font remains usable.
      if (hasSample) {
        pendingSamples.delete(sampleText);
      } else {
        defaultLoadPromise = null;
      }
    });

  if (hasSample) {
    pendingSamples.set(sampleText, tracked);
  } else {
    defaultLoadPromise = tracked;
  }

  return tracked;
}

/**
 * Subscribe to handwritten font load completion (initial load and any
 * subsequent unicode-range subset loads). Returns an unsubscribe function.
 */
export function onHandwrittenFontLoaded(listener: FontLoadedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset internal font-load state (for unit tests). */
export function resetHandwrittenFontStateForTest(): void {
  if (loadingDoneBound && typeof document !== 'undefined') {
    document.fonts?.removeEventListener?.('loadingdone', handleLoadingDone);
  }
  defaultLoadPromise = null;
  loadedSamples.clear();
  pendingSamples.clear();
  loaded = false;
  loadingDoneBound = false;
  listeners.clear();
}
