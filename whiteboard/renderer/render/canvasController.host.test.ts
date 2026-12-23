// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createWhiteboardCanvasController } from './canvasController';
import { resetHandwrittenFontStateForTest } from './font';
import { invalidateWhiteboardPaletteCache } from './theme';

afterEach(() => {
  invalidateWhiteboardPaletteCache();
  resetHandwrittenFontStateForTest();
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

describe('createWhiteboardCanvasController', () => {
  it('coalesces rAF repaints, handles theme/font changes, and cleans up on dispose', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const sceneCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn()
    };
    const overlayCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn()
    };

    const sceneCanvas = document.createElement('canvas');
    const overlayCanvas = document.createElement('canvas');
    vi.spyOn(sceneCanvas, 'getContext').mockReturnValue(
      sceneCtx as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(overlayCanvas, 'getContext').mockReturnValue(
      overlayCtx as unknown as CanvasRenderingContext2D
    );

    const loadSpy = vi.fn().mockResolvedValue([]);
    let loadingListener: ((event: Event) => void) | undefined;
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: loadSpy,
        addEventListener: (_type: string, cb: (event: Event) => void) => {
          loadingListener = cb;
        },
        removeEventListener: vi.fn()
      }
    });

    const session = createWhiteboardSession({ elements: createElementRegistry() });
    const onFontLoaded = vi.fn();
    const controller = createWhiteboardCanvasController({
      sceneCanvas,
      overlayCanvas,
      session,
      measureEnv: createMockMeasureEnv(),
      getInteractionState: () => ({
        mode: 'edit',
        selection: [],
        draftElements: undefined,
        previewElements: [],
        hoveredElementId: undefined,
        marquee: undefined,
        snapGuides: [],
        bindingHighlight: undefined,
        editingTextId: undefined
      }),
      onFontLoaded
    });

    controller.resize({ width: 800, height: 600 }, 2);
    expect(sceneCanvas.width).toBe(1600);
    expect(sceneCanvas.height).toBe(1200);
    expect(rafQueue).toHaveLength(1);

    // Coalesce additional paints in same frame
    controller.schedulePaint({ overlay: true });
    controller.schedulePaint({ scene: true });
    expect(rafQueue).toHaveLength(1);

    rafQueue.shift()!(0);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(overlayCtx.clearRect).toHaveBeenCalledTimes(1);

    // Theme change schedules repaint
    document.documentElement.setAttribute('data-theme', 'light');
    await Promise.resolve();
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()!(0);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(2);

    // Font subset loadingdone triggers callback + repaint
    loadingListener?.({ fontfaces: [{ family: 'Excalifont' }] } as unknown as Event);
    expect(onFontLoaded).toHaveBeenCalled();
    expect(rafQueue).toHaveLength(1);

    controller.dispose();
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });
});
