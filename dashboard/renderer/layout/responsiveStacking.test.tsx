// @vitest-environment happy-dom
import { StrictMode, useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import {
  STACKING_BREAKPOINT_PX,
  shouldStackWidgets,
  getStackedWidgetOrder,
  useResponsiveStacking
} from './responsiveStacking';

describe('responsiveStacking pure functions', () => {
  describe('shouldStackWidgets breakpoint switch', () => {
    it('returns true only in View Mode when container width is below 768px', () => {
      expect(shouldStackWidgets(767, false)).toBe(true);
      expect(shouldStackWidgets(600, false)).toBe(true);
      expect(shouldStackWidgets(320, false)).toBe(true);

      // At or above breakpoint
      expect(shouldStackWidgets(768, false)).toBe(false);
      expect(shouldStackWidgets(1024, false)).toBe(false);

      // Zero or negative width
      expect(shouldStackWidgets(0, false)).toBe(false);
      expect(shouldStackWidgets(-10, false)).toBe(false);
    });

    it('returns false in Edit Mode regardless of container width', () => {
      expect(shouldStackWidgets(767, true)).toBe(false);
      expect(shouldStackWidgets(600, true)).toBe(false);
      expect(shouldStackWidgets(320, true)).toBe(false);
      expect(shouldStackWidgets(768, true)).toBe(false);
      expect(shouldStackWidgets(1200, true)).toBe(false);
    });

    it('exports STACKING_BREAKPOINT_PX constant as 768', () => {
      expect(STACKING_BREAKPOINT_PX).toBe(768);
    });
  });

  describe('getStackedWidgetOrder', () => {
    it('handles empty widget array', () => {
      expect(getStackedWidgetOrder([])).toEqual([]);
    });

    it('handles a single widget', () => {
      const widget = { id: 'w1', x: 2, y: 3 };
      expect(getStackedWidgetOrder([widget])).toEqual([widget]);
    });

    it('sorts widgets in visual reading order (y * 12 + x)', () => {
      const w1 = { id: 'w1', x: 6, y: 0 }; // pos 6
      const w2 = { id: 'w2', x: 0, y: 1 }; // pos 12
      const w3 = { id: 'w3', x: 0, y: 0 }; // pos 0
      const w4 = { id: 'w4', x: 4, y: 1 }; // pos 16

      const sorted = getStackedWidgetOrder([w1, w2, w3, w4]);
      expect(sorted.map(w => w.id)).toEqual(['w3', 'w1', 'w2', 'w4']);
    });

    it('breaks ties deterministically by widget id', () => {
      const wA = { id: 'beta', x: 0, y: 0 };
      const wB = { id: 'alpha', x: 0, y: 0 };

      const sorted = getStackedWidgetOrder([wA, wB]);
      expect(sorted.map(w => w.id)).toEqual(['alpha', 'beta']);
    });
  });
});

describe('useResponsiveStacking hook', () => {
  function TestComponent({ isEditMode }: { isEditMode: boolean }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const { containerWidth, isStacked } = useResponsiveStacking(containerRef, isEditMode);

    return (
      <div ref={containerRef} data-testid="container" style={{ width: 600 }}>
        <span data-testid="width">{containerWidth}</span>
        <span data-testid="stacked">{isStacked ? 'stacked' : 'grid'}</span>
      </div>
    );
  }

  it('renders under StrictMode without throwing and updates on ResizeObserver entry', () => {
    let observerCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallback = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        observerCallback = null;
      }
    }
    const origRO = window.ResizeObserver;
    window.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const { unmount } = render(
        <StrictMode>
          <TestComponent isEditMode={false} />
        </StrictMode>
      );

      expect(screen.getByTestId('container')).toBeDefined();

      // The hook reads the element's clientWidth (padding included), like its first measurement.
      const container = screen.getByTestId('container');
      const setClientWidth = (value: number) =>
        Object.defineProperty(container, 'clientWidth', { configurable: true, value });
      const fire = () =>
        act(() => {
          observerCallback?.(
            [{ target: container } as unknown as ResizeObserverEntry],
            {} as ResizeObserver
          );
        });

      // Trigger ResizeObserver with 600px
      setClientWidth(600);
      fire();

      expect(screen.getByTestId('width').textContent).toBe('600');
      expect(screen.getByTestId('stacked').textContent).toBe('stacked');

      // Trigger ResizeObserver with 900px
      setClientWidth(900);
      fire();

      expect(screen.getByTestId('width').textContent).toBe('900');
      expect(screen.getByTestId('stacked').textContent).toBe('grid');

      unmount();
      expect(observerCallback).toBeNull();
    } finally {
      window.ResizeObserver = origRO;
    }
  });
});
