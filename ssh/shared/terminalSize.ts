const MAX_COLS = 1000;
const MAX_ROWS = 500;

/**
 * A terminal size safe to hand xterm and the server. The renderer sends
 * these, and @xterm/headless throws on zero, negative or non-integer sizes —
 * which in the worker would take down every session on the host.
 */
export function clampSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const clamp = (v: unknown, fallback: number, max: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
  };
  return { cols: clamp(cols, 80, MAX_COLS), rows: clamp(rows, 24, MAX_ROWS) };
}
