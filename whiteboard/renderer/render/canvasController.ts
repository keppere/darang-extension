import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type {
  BindingHighlight,
  CanvasSize,
  EditorMode,
  SnapGuide
} from '@ext/whiteboard/renderer/core/editorContext';
import type { Bounds } from '@ext/whiteboard/renderer/core/geometry';
import type { RotationFrame } from '@ext/whiteboard/renderer/core/rotation';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createDrawCache } from './drawCache';
import { onHandwrittenFontLoaded, loadHandwrittenFont } from './font';
import { paintOverlayCanvas } from './overlayPainter';
import { paintSceneCanvas } from './painter';
import { subscribeWhiteboardThemeChange } from './theme';

export interface RenderInteractionSnapshot {
  readonly mode: EditorMode;
  readonly selection: readonly string[];
  readonly draftElements: ReadonlyMap<string, WhiteboardElement> | undefined;
  readonly previewElements: readonly WhiteboardElement[];
  readonly hoveredElementId: string | undefined;
  readonly marquee: Bounds | undefined;
  readonly snapGuides: readonly SnapGuide[];
  readonly bindingHighlight: BindingHighlight | undefined;
  readonly rotationFrame?: RotationFrame | undefined;
  readonly editingTextId: string | undefined;
}

export interface CanvasControllerOptions {
  sceneCanvas: HTMLCanvasElement;
  overlayCanvas: HTMLCanvasElement;
  session: WhiteboardSession;
  measureEnv: MeasureEnv;
  getInteractionState: () => RenderInteractionSnapshot;
  onFontLoaded?: () => void;
}

export interface WhiteboardCanvasController {
  resize(size: CanvasSize, dpr?: number): void;
  schedulePaint(targets?: { scene?: boolean; overlay?: boolean }): void;
  flushPaint(): void;
  dispose(): void;
}

function getDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  return Math.max(1, window.devicePixelRatio || 1);
}

function syncCanvasResolution(canvas: HTMLCanvasElement, size: CanvasSize, dpr: number): boolean {
  const targetWidth = Math.max(0, Math.round(size.width * dpr));
  const targetHeight = Math.max(0, Math.round(size.height * dpr));
  if (canvas.width === targetWidth && canvas.height === targetHeight) {
    return false;
  }
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  return true;
}

/**
 * Coordinates rAF-coalesced dual-canvas rendering, DPR sizing, local draw caching,
 * theme-change repaints and handwritten font reload repaints for one board instance.
 */
export function createWhiteboardCanvasController(
  options: CanvasControllerOptions
): WhiteboardCanvasController {
  const drawCache = createDrawCache();
  let size: CanvasSize = { width: 0, height: 0 };
  let dpr = getDevicePixelRatio();
  let sceneDirty = true;
  let overlayDirty = true;
  let pending = false;
  let rafId: number | null = null;
  let disposed = false;

  const scheduleFrame = (): void => {
    if (disposed || pending) return;
    if (typeof requestAnimationFrame === 'function') {
      pending = true;
      const id = requestAnimationFrame(() => {
        pending = false;
        rafId = null;
        flushPaint();
      });
      if (pending) {
        rafId = id;
      }
    } else {
      flushPaint();
    }
  };

  const flushPaint = (): void => {
    if (disposed) return;
    if (size.width <= 0 || size.height <= 0) {
      sceneDirty = false;
      overlayDirty = false;
      return;
    }

    const currentDpr = getDevicePixelRatio();
    if (currentDpr !== dpr) {
      dpr = currentDpr;
      syncCanvasResolution(options.sceneCanvas, size, dpr);
      syncCanvasResolution(options.overlayCanvas, size, dpr);
      sceneDirty = true;
      overlayDirty = true;
    }

    const interaction = options.getInteractionState();
    const scene = options.session.getScene();
    const viewport = options.session.getViewport();

    if (sceneDirty) {
      sceneDirty = false;
      const sceneCtx = options.sceneCanvas.getContext('2d');
      if (sceneCtx) {
        const hiddenElementIds = interaction.editingTextId
          ? new Set([interaction.editingTextId])
          : undefined;
        paintSceneCanvas(sceneCtx, {
          scene,
          elements: options.session.elements,
          measureEnv: options.measureEnv,
          viewport,
          canvasSize: size,
          dpr,
          drawCache,
          drafts: interaction.draftElements,
          hiddenElementIds
        });
      }
    }

    if (overlayDirty) {
      overlayDirty = false;
      const overlayCtx = options.overlayCanvas.getContext('2d');
      if (overlayCtx) {
        const effectiveMap = new Map<string, WhiteboardElement>();
        for (const el of scene.elements) {
          effectiveMap.set(el.id, interaction.draftElements?.get(el.id) ?? el);
        }
        const selectedElements: WhiteboardElement[] = [];
        for (const id of interaction.selection) {
          const el = effectiveMap.get(id);
          if (el) selectedElements.push(el);
        }
        const hoveredElement = interaction.hoveredElementId
          ? effectiveMap.get(interaction.hoveredElementId)
          : undefined;
        const highlightedTarget = interaction.bindingHighlight
          ? effectiveMap.get(interaction.bindingHighlight.elementId)
          : undefined;

        paintOverlayCanvas(overlayCtx, {
          elements: options.session.elements,
          measureEnv: options.measureEnv,
          viewport,
          canvasSize: size,
          mode: interaction.mode,
          dpr,
          selectedElements,
          previewElements: interaction.previewElements,
          hoveredElement,
          marquee: interaction.marquee,
          snapGuides: interaction.snapGuides,
          bindingHighlight: interaction.bindingHighlight,
          highlightedTarget,
          rotationFrame: interaction.rotationFrame
        });
      }
    }
  };

  const schedulePaint = (targets: { scene?: boolean; overlay?: boolean } = {}): void => {
    if (disposed) return;
    if (targets.scene ?? true) sceneDirty = true;
    if (targets.overlay ?? true) overlayDirty = true;
    scheduleFrame();
  };

  const unsubscribeTheme = subscribeWhiteboardThemeChange(() => {
    schedulePaint({ scene: true, overlay: true });
  });

  const unsubscribeFont = onHandwrittenFontLoaded(() => {
    drawCache.clear();
    options.onFontLoaded?.();
    schedulePaint({ scene: true, overlay: true });
  });

  void loadHandwrittenFont();

  return {
    resize(nextSize, nextDpr) {
      if (disposed) return;
      const resolvedDpr = nextDpr ?? getDevicePixelRatio();
      const sizeChanged = nextSize.width !== size.width || nextSize.height !== size.height;
      const dprChanged = resolvedDpr !== dpr;
      size = nextSize;
      dpr = resolvedDpr;
      const sceneResized = syncCanvasResolution(options.sceneCanvas, size, dpr);
      const overlayResized = syncCanvasResolution(options.overlayCanvas, size, dpr);
      if (sizeChanged || dprChanged || sceneResized || overlayResized) {
        schedulePaint({ scene: true, overlay: true });
      }
    },
    schedulePaint,
    flushPaint,
    dispose() {
      disposed = true;
      pending = false;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      unsubscribeTheme();
      unsubscribeFont();
      drawCache.clear();
    }
  };
}
