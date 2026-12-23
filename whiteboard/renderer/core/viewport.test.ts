import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  getVisibleSceneBounds,
  panViewport,
  resetZoomAtCenter,
  sceneToScreen,
  screenToScene,
  zoomToFitBounds,
  zoomViewportAtPoint,
  zoomViewportByFactor
} from './viewport';

describe('viewport maths', () => {
  it('clamps zoom between 10% and 2000% and handles invalid values', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(50)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(-2)).toBe(1);
  });

  it('round-trips screen and scene coordinates', () => {
    const viewport = { scrollX: 120, scrollY: -40, zoom: 2.5 };
    const scenePt = { x: 80, y: 100 };
    const screenPt = sceneToScreen(scenePt, viewport);
    expect(screenPt).toEqual({ x: 500, y: 150 });
    expect(screenToScene(screenPt, viewport)).toEqual(scenePt);
  });

  it('computes visible scene bounds with optional padding', () => {
    const bounds = getVisibleSceneBounds(
      { scrollX: 50, scrollY: 20, zoom: 2 },
      { width: 800, height: 600 },
      10
    );
    expect(bounds).toEqual({ x: -60, y: -30, width: 420, height: 320 });
  });

  it('pans viewport by screen delta scaled by zoom', () => {
    const next = panViewport({ scrollX: 10, scrollY: 20, zoom: 2 }, 100, -40);
    expect(next).toEqual({ scrollX: 60, scrollY: 0, zoom: 2 });
  });

  it('zooms at the cursor keeping the anchored scene point fixed', () => {
    const start = { scrollX: 100, scrollY: 50, zoom: 1 };
    const anchor = { x: 400, y: 300 };
    const sceneAtAnchorBefore = screenToScene(anchor, start);

    const zoomedIn = zoomViewportAtPoint(start, 2.5, anchor);
    expect(zoomedIn.zoom).toBe(2.5);
    const screenAfter = sceneToScreen(sceneAtAnchorBefore, zoomedIn);
    expect(screenAfter.x).toBeCloseTo(anchor.x, 8);
    expect(screenAfter.y).toBeCloseTo(anchor.y, 8);

    const clamped = zoomViewportByFactor(zoomedIn, 100, anchor);
    expect(clamped.zoom).toBe(MAX_ZOOM);
  });

  it('resets zoom to 100% centred on the canvas', () => {
    const start = { scrollX: -50, scrollY: -25, zoom: 2 };
    const canvasSize = { width: 800, height: 600 };
    const centerBefore = screenToScene({ x: 400, y: 300 }, start);

    const reset = resetZoomAtCenter(start, canvasSize);
    expect(reset.zoom).toBe(1);
    const centerAfter = screenToScene({ x: 400, y: 300 }, reset);
    expect(centerAfter.x).toBeCloseTo(centerBefore.x, 8);
    expect(centerAfter.y).toBeCloseTo(centerBefore.y, 8);
  });

  it('zooms to fit bounds, centring content and respecting maxZoom', () => {
    const canvasSize = { width: 1000, height: 800 };
    const largeBounds = { x: 0, y: 0, width: 2000, height: 1000 };
    const fitLarge = zoomToFitBounds(largeBounds, canvasSize, { padding: 50, maxZoom: 1 });
    expect(fitLarge.zoom).toBeCloseTo(900 / 2000, 6);
    const screenCenter = sceneToScreen({ x: 1000, y: 500 }, fitLarge);
    expect(screenCenter.x).toBeCloseTo(500, 6);
    expect(screenCenter.y).toBeCloseTo(400, 6);

    const smallBounds = { x: 100, y: 100, width: 80, height: 40 };
    const fitSmallCapped = zoomToFitBounds(smallBounds, canvasSize, { padding: 48, maxZoom: 1 });
    expect(fitSmallCapped.zoom).toBe(1);

    const fitSmallZoomed = zoomToFitBounds(smallBounds, canvasSize, { padding: 48, maxZoom: 4 });
    expect(fitSmallZoomed.zoom).toBe(4);

    expect(zoomToFitBounds(smallBounds, { width: 0, height: 0 })).toEqual(DEFAULT_VIEWPORT);
  });
});
