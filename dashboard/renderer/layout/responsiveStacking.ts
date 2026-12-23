import { useState, useEffect, useLayoutEffect } from 'react';

export const STACKING_BREAKPOINT_PX = 768;

/**
 * Determine whether widgets should stack vertically in normal document flow.
 * True only in View Mode when container width is below 768px.
 * In Edit Mode, standard 12-column layout is retained with horizontal scroll.
 */
export function shouldStackWidgets(containerWidth: number, isEditMode: boolean): boolean {
  if (isEditMode) return false;
  return containerWidth > 0 && containerWidth < STACKING_BREAKPOINT_PX;
}

/**
 * Order widgets for stacked view according to visual reading order: y * 12 + x.
 * Breaks ties deterministically via widget id.
 */
export function getStackedWidgetOrder<T extends { x: number; y: number; id?: string }>(
  widgets: readonly T[]
): T[] {
  return [...widgets].sort((a, b) => {
    const posA = a.y * 12 + a.x;
    const posB = b.y * 12 + b.x;
    if (posA !== posB) return posA - posB;
    if (a.id && b.id) return a.id.localeCompare(b.id);
    return 0;
  });
}

/**
 * Measure container width via ResizeObserver and compute responsive stacking state.
 */
export function useResponsiveStacking(
  containerRef: React.RefObject<HTMLDivElement | null>,
  isEditMode: boolean
): {
  containerWidth: number;
  isStacked: boolean;
} {
  const [containerWidth, setContainerWidth] = useState<number>(1200);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (el.clientWidth > 0) {
      setContainerWidth(el.clientWidth);
    }
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        // clientWidth, like the initial read: contentRect would leave the container's padding out.
        const width = (entry.target as HTMLElement).clientWidth;
        if (width > 0) {
          setContainerWidth(width);
        }
      }
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [containerRef]);

  const isStacked = shouldStackWidgets(containerWidth, isEditMode);

  return { containerWidth, isStacked };
}
