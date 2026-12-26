/** Browsers stop laying out elements somewhat above this many pixels. */
const MAX_SCROLL_HEIGHT = 15_000_000;

/** How the scrollbar maps to a list that can be taller than an element may be. */
export interface ScrollScale {
  /** Of the element that is scrolled. */
  height: number;
  /** The furthest the list goes. */
  maxTop: number;
  topOf: (scrollTop: number) => number;
  scrollTopOf: (top: number) => number;
}

export function scrollScale(listHeight: number, viewHeight: number): ScrollScale {
  const height = Math.min(listHeight, MAX_SCROLL_HEIGHT);
  const maxTop = Math.max(0, listHeight - viewHeight);
  const maxScrollTop = Math.max(0, height - viewHeight);
  const ratio = maxScrollTop === 0 ? 1 : maxTop / maxScrollTop;
  return {
    height,
    maxTop,
    topOf: scrollTop => Math.min(scrollTop * ratio, maxTop),
    scrollTopOf: top => top / ratio
  };
}
