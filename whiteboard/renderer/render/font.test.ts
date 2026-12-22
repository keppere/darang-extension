// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getHandwrittenFontFamily,
  isHandwrittenFontLoaded,
  loadHandwrittenFont,
  onHandwrittenFontLoaded,
  resetHandwrittenFontStateForTest,
  UI_FONT_FALLBACK_STACK
} from './font';

afterEach(() => {
  resetHandwrittenFontStateForTest();
  document.documentElement.style.removeProperty('--font-ui');
  vi.restoreAllMocks();
});

describe('whiteboard handwritten font loader', () => {
  it('returns a font-family string with Excalifont and UI fallback stack, preferring --font-ui', () => {
    const fallbackFamily = getHandwrittenFontFamily();
    expect(fallbackFamily).toContain('Excalifont');
    expect(fallbackFamily).toContain(UI_FONT_FALLBACK_STACK);

    document.documentElement.style.setProperty('--font-ui', "'CustomUI', sans-serif");
    expect(getHandwrittenFontFamily()).toBe("'Excalifont', 'CustomUI', sans-serif");
  });

  it('loads once via document.fonts.load and notifies subscribers', async () => {
    const loadSpy = vi.fn().mockResolvedValue([]);
    const addListenerSpy = vi.fn();
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: loadSpy,
        addEventListener: addListenerSpy
      }
    });

    const onLoaded = vi.fn();
    const unsubscribe = onHandwrittenFontLoaded(onLoaded);

    expect(isHandwrittenFontLoaded()).toBe(false);
    const p1 = loadHandwrittenFont();
    const p2 = loadHandwrittenFont();
    expect(p1).toBe(p2);

    await p1;
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(isHandwrittenFontLoaded()).toBe(true);
    expect(onLoaded).toHaveBeenCalledTimes(1);

    // Calling again after load does not re-notify or re-fetch
    await loadHandwrittenFont();
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(onLoaded).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it('forwards sampleText to document.fonts.load for non-ASCII subsets even after initial load', async () => {
    const loadSpy = vi.fn().mockResolvedValue([{ family: 'Excalifont' }]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: loadSpy,
        addEventListener: vi.fn()
      }
    });

    const onLoaded = vi.fn();
    onHandwrittenFontLoaded(onLoaded);

    await loadHandwrittenFont();
    expect(loadSpy).toHaveBeenCalledWith('16px "Excalifont"');

    const sample = 'Привет Ω ă';
    await loadHandwrittenFont(sample);
    expect(loadSpy).toHaveBeenCalledWith('16px "Excalifont"', sample);
    expect(onLoaded).toHaveBeenCalledTimes(2);

    // Cached for the same sampleText
    await loadHandwrittenFont(sample);
    expect(loadSpy).toHaveBeenCalledTimes(2);
  });

  it('allows retrying if document.fonts.load rejects', async () => {
    const loadSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error('load failed'))
      .mockResolvedValueOnce([]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: loadSpy,
        addEventListener: vi.fn()
      }
    });

    await loadHandwrittenFont();
    expect(isHandwrittenFontLoaded()).toBe(false);

    await loadHandwrittenFont();
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(isHandwrittenFontLoaded()).toBe(true);
  });

  it('notifies subscribers when loadingdone fires for an Excalifont unicode-range subset', () => {
    let listener: ((event: Event) => void) | undefined;
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: vi.fn().mockResolvedValue([]),
        addEventListener: (_type: string, cb: (event: Event) => void) => {
          listener = cb;
        },
        removeEventListener: vi.fn()
      }
    });

    const onLoaded = vi.fn();
    onHandwrittenFontLoaded(onLoaded);
    void loadHandwrittenFont();

    expect(listener).toBeDefined();
    listener!({ fontfaces: [{ family: 'Excalifont' }] } as unknown as Event);
    expect(onLoaded).toHaveBeenCalledTimes(1);
  });
});
