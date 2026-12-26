import type { WebContents } from 'electron';

/** Runs `work` when a window it was told of is closed or loaded anew: that window no longer knows what it started. */
export function createWindowEnd(work: () => void): (window: WebContents) => void {
  const watched = new WeakSet<WebContents>();
  return window => {
    if (watched.has(window)) return;
    watched.add(window);
    window.on('did-navigate', work);
    window.on('render-process-gone', work);
    window.once('destroyed', work);
  };
}
