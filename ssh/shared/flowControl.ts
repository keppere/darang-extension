/**
 * Output back-pressure between the SSH channel and the renderer's xterm.js.
 *
 * xterm.js parses a few MB/s at best. Without this, `cat huge.log` or `yes`
 * queues output in the renderer without bound and freezes the window. The
 * renderer acks bytes as xterm finishes writing them; when too much is in
 * flight the SSH channel is paused, which pushes back through TCP to the
 * remote program — the same thing a real terminal does. The watermark scheme
 * is the one xterm.js documents for flow control.
 */
export const HIGH_WATERMARK = 512 * 1024;
export const LOW_WATERMARK = 128 * 1024;

export class FlowController {
  private unacked = 0;
  private paused = false;

  constructor(
    private readonly pause: () => void,
    private readonly resume: () => void
  ) {}

  /** Bytes just posted to the renderer. */
  sent(bytes: number): void {
    this.unacked += bytes;
    if (!this.paused && this.unacked > HIGH_WATERMARK) {
      this.paused = true;
      this.pause();
    }
  }

  /** Bytes the renderer reports xterm has finished writing. */
  acked(bytes: number): void {
    this.unacked = Math.max(0, this.unacked - bytes);
    if (this.paused && this.unacked < LOW_WATERMARK) {
      this.paused = false;
      this.resume();
    }
  }

  /**
   * Forget everything in flight — the renderer that owed the acks is gone
   * (detached or reloaded). Output keeps flowing into the worker's own
   * headless terminal meanwhile, so the channel must not stay paused.
   */
  reset(): void {
    this.unacked = 0;
    if (this.paused) {
      this.paused = false;
      this.resume();
    }
  }

  get isPaused(): boolean {
    return this.paused;
  }
}
