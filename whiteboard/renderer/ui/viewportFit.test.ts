import { describe, expect, it } from 'vitest';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { rectangleElement } from '@ext/whiteboard/renderer/elements/rectangle';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { DEFAULT_VIEWPORT } from '@ext/whiteboard/renderer/core/viewport';
import { fitViewportToScene, hasVisibleSceneContent, isDefaultViewport } from './viewportFit';

describe('viewportFit helpers', () => {
  it('fits a non-empty board opened at default viewport capped at 100%', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);

    const smallBox = rectangleElement.createDefault({
      id: 'r1',
      x: 500,
      y: 400,
      width: 100,
      height: 60
    });
    const session = createWhiteboardSession({
      elements,
      scene: { type: 'darang-whiteboard', version: 1, elements: [smallBox] }
    });

    expect(isDefaultViewport(session.getViewport())).toBe(true);
    expect(fitViewportToScene(session, { width: 800, height: 600 })).toBe(true);
    // Capped at 100% zoom and centered on (550, 430)
    expect(session.getViewport().zoom).toBe(1);
    expect(session.getViewport().scrollX).toBe(-150);
    expect(session.getViewport().scrollY).toBe(-130);

    // Calling again once moved off DEFAULT_VIEWPORT is a no-op
    expect(fitViewportToScene(session, { width: 800, height: 600 })).toBe(false);

    // Huge board scales down below 100%
    const hugeBox = rectangleElement.createDefault({
      id: 'r2',
      x: 0,
      y: 0,
      width: 2000,
      height: 1000
    });
    const largeSession = createWhiteboardSession({
      elements,
      scene: { type: 'darang-whiteboard', version: 1, elements: [hugeBox] }
    });
    expect(fitViewportToScene(largeSession, { width: 800, height: 600 })).toBe(true);
    expect(largeSession.getViewport().zoom).toBeLessThan(1);
  });

  it('detects whether any element is visible inside the viewport', () => {
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 50, y: 50, width: 100, height: 80 });

    expect(
      hasVisibleSceneContent([r1], elements, DEFAULT_VIEWPORT, { width: 800, height: 600 })
    ).toBe(true);
    expect(
      hasVisibleSceneContent(
        [r1],
        elements,
        { scrollX: -2000, scrollY: -2000, zoom: 1 },
        { width: 800, height: 600 }
      )
    ).toBe(false);
    // Empty board or unmeasured 0x0 canvas returns true so "Back to content" stays hidden
    expect(
      hasVisibleSceneContent(
        [],
        elements,
        { scrollX: -2000, scrollY: -2000, zoom: 1 },
        { width: 800, height: 600 }
      )
    ).toBe(true);
    expect(
      hasVisibleSceneContent(
        [r1],
        elements,
        { scrollX: -2000, scrollY: -2000, zoom: 1 },
        { width: 0, height: 0 }
      )
    ).toBe(true);
  });
});
