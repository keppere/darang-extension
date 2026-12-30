import { describe, expect, it, vi } from 'vitest';
import { project } from './camera';
import type { UniverseColors } from './colors';
import { createRunner, type RunnerEnvironment, type UniverseRunner } from './runner';

vi.setConfig({ testTimeout: 60_000 });

const COLORS: UniverseColors = {
  text: [220, 220, 220],
  secondary: [180, 180, 180],
  muted: [140, 140, 140],
  accent: [80, 140, 255],
  warning: [240, 180, 60],
  error: [230, 80, 80],
  bg: [20, 22, 28],
  dark: true
};

/** A canvas context that draws nothing and accepts everything: enough for the drawing code to run. */
function fakeContext(
  canvas: unknown,
  calls: Record<string, number>,
  texts: string[]
): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => {} };
  const target: Record<string, unknown> = { canvas };
  return new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      return (...args: unknown[]) => {
        calls[key] = (calls[key] ?? 0) + 1;
        if (key === 'fillText') texts.push(String(args[0]));
        if (key === 'measureText') return { width: String(args[0]).length * 6 };
        return key === 'createRadialGradient' ? gradient : undefined;
      };
    },
    set(t, key: string, value) {
      t[key] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
}

type FakeCanvas = HTMLCanvasElement & {
  calls: Record<string, number>;
  /** The names and words drawn. */
  texts: string[];
  /** What the context was asked for with. */
  settings: unknown;
};

/** A canvas whose context is always the same one, and which counts what is called on it (`canvas.calls`). */
function fakeCanvas(): FakeCanvas {
  const calls: Record<string, number> = {};
  const texts: string[] = [];
  const canvas: Record<string, unknown> = { width: 0, height: 0, style: {}, calls, texts };
  const ctx = fakeContext(canvas, calls, texts);
  canvas.getContext = (_kind: string, settings: unknown) => {
    canvas.settings = settings;
    return ctx;
  };
  return canvas as unknown as FakeCanvas;
}

/** A clock and a frame queue the test turns by hand. */
function fakeEnvironment(
  seed = 5
): RunnerEnvironment & { frame: (ms: number) => void; time: () => number } {
  let now = 0;
  let next = 1;
  const callbacks = new Map<number, (t: number) => void>();
  return {
    requestFrame: cb => {
      callbacks.set(next, cb);
      return next++;
    },
    cancelFrame: h => callbacks.delete(h),
    devicePixelRatio: () => 1,
    seed: () => seed,
    now: () => now,
    time: () => now,
    frame(ms) {
      now += ms;
      const due = [...callbacks.entries()];
      callbacks.clear();
      for (const [, cb] of due) cb(now);
    }
  };
}

function make(
  width = 1000,
  height = 600
): {
  runner: UniverseRunner;
  env: ReturnType<typeof fakeEnvironment>;
  canvas: FakeCanvas;
  overlay: FakeCanvas;
} {
  const env = fakeEnvironment();
  const canvas = fakeCanvas();
  const overlay = fakeCanvas();
  const runner = createRunner(canvas, overlay, COLORS, env);
  runner.resize(width, height);
  return { runner, env, canvas, overlay };
}

/** Run the loop for `seconds` of real time at 60 fps. */
function runFor(env: ReturnType<typeof fakeEnvironment>, seconds: number): void {
  for (let i = 0; i < seconds * 60; i++) env.frame(1000 / 60);
}

describe('the universe runner', () => {
  it('seeds a universe sized to the page, drawn at the page size', () => {
    const { runner, canvas } = make(1200, 900);
    expect(runner.sim?.p.width).toBe(1200);
    expect(runner.sim?.p.height).toBe(900);
    expect(runner.sim?.bodies.length).toBeGreaterThan(100);
    expect(canvas.width).toBe(1200);
    expect(canvas.style.width).toBe('1200px');
  });

  it('draws a very big page at a lower resolution, but never below half', () => {
    const big = make(3000, 4000);
    expect(big.canvas.width).toBeLessThan(3000);
    expect(big.canvas.width).toBeGreaterThanOrEqual(1500);
  });

  it('moves the universe only while it is running, and not while paused', () => {
    const { runner, env } = make();
    const t0 = runner.sim!.time;
    runFor(env, 2);
    expect(runner.sim!.time).toBe(t0); // not running yet
    runner.setRunning(true);
    runFor(env, 3);
    const t1 = runner.sim!.time;
    expect(t1 - t0).toBeGreaterThan(2.5);
    expect(t1 - t0).toBeLessThan(3.5);
    runner.set('paused', true);
    runFor(env, 2);
    expect(runner.sim!.time).toBe(t1);
    runner.set('paused', false);
    runner.set('speed', 4);
    runFor(env, 2);
    expect(runner.sim!.time - t1).toBeGreaterThan(7);
  });

  it('draws about 30 frames a second while idle, and every frame while the camera is being moved', () => {
    const { runner, env, canvas } = make();
    runner.setRunning(true);
    const before = canvas.calls.fillRect ?? 0; // one fade-fill per drawn frame (trails are on)
    runFor(env, 5);
    const idle = (canvas.calls.fillRect ?? 0) - before;
    expect(idle).toBeGreaterThan(100);
    expect(idle).toBeLessThan(170);
    runner.boost();
    const mid = canvas.calls.fillRect ?? 0;
    runFor(env, 1);
    expect((canvas.calls.fillRect ?? 0) - mid).toBeGreaterThan(55);
  });

  it('selects a body on click, works out where it is going, and says how that ends', () => {
    const { runner, env } = make();
    runner.setRunning(true);
    const sim = runner.sim!;
    const body = sim.bodies.find(b => b.kind === 'star')!;
    runner.click(body);
    expect(runner.overlay.selected).toBe(body);
    runFor(env, 1);
    expect(runner.overlay.prediction?.body).toBe(body);
    expect(runner.overlay.prediction?.points.length).toBeGreaterThan(2);
    runner.click(null);
    expect(runner.overlay.selected).toBeNull();
  });

  it('picks the body drawn at a point', () => {
    const { runner } = make();
    const sim = runner.sim!;
    const body = sim.bodies.find(b => b.kind === 'star' && project(sim, b).front)!;
    const q = project(sim, body);
    expect(runner.pick(q.x, q.y)).toBeTruthy();
    expect(runner.pick(-500, -500)).toBeNull();
  });

  it('aims the selected body at the next one clicked, keeping its speed, and can put it in orbit instead', () => {
    const { runner } = make();
    const sim = runner.sim!;
    const [a, b] = sim.bodies.filter(x => x.kind === 'planet');
    runner.select(a!);
    const speed = Math.hypot(a!.vx, a!.vy, a!.vz);
    runner.beginAim('aim');
    expect(runner.overlay.aim).toBe('aim');
    runner.click(b!);
    expect(runner.overlay.aim).toBe(false);
    const d = Math.hypot(b!.x - a!.x, b!.y - a!.y, b!.z - a!.z);
    const dot =
      (a!.vx * (b!.x - a!.x) + a!.vy * (b!.y - a!.y) + a!.vz * (b!.z - a!.z)) /
      (d * Math.hypot(a!.vx, a!.vy, a!.vz));
    expect(dot).toBeCloseTo(1, 9);
    expect(Math.hypot(a!.vx, a!.vy, a!.vz)).toBeCloseTo(Math.max(0.3, speed), 9);
    runner.beginAim('orbit');
    runner.click(b!);
    expect(runner.overlay.aim).toBe(false);
    // A click on empty space (or the same body) only ends the aim.
    runner.beginAim('aim');
    const v = [a!.vx, a!.vy, a!.vz];
    runner.click(null);
    expect([a!.vx, a!.vy, a!.vz]).toEqual(v);
    expect(runner.overlay.aim).toBe(false);
  });

  it('edits the selected body: type, mass, speed, direction, removal', () => {
    const { runner, env } = make();
    runner.setRunning(true);
    const body = runner.sim!.bodies.find(b => b.kind === 'planet')!;
    runner.select(body);
    runner.editSpeed(11);
    expect(Math.hypot(body.vx, body.vy, body.vz)).toBeCloseTo(11, 9);
    const vx = body.vx;
    runner.reverseSelected();
    expect(body.vx).toBeCloseTo(-vx, 9);
    runner.editMass(80);
    expect(body.kind).toBe('star');
    runner.editKind('hole');
    expect(body.kind).toBe('hole');
    runner.removeSelected();
    expect(runner.overlay.selected).toBeNull();
    runFor(env, 1);
    expect(runner.sim!.bodies).not.toContain(body);
  });

  it('takes a removed body out at once while paused: not counted, picked, drawn or named', () => {
    const { runner, env, canvas, overlay } = make();
    runner.set('scene', 'solar');
    runner.setRunning(true);
    runner.set('paused', true);
    runFor(env, 1);
    const sun = runner.sim!.bodies.find(b => b.name === 'Sun')!;
    const at = project(runner.sim!, sun);
    const count = runner.sim!.bodies.length;
    runner.setHover(sun);
    runner.select(sun);
    const wiped = canvas.calls.clearRect ?? 0;
    overlay.texts.length = 0;
    runner.removeSelected();
    runFor(env, 1);
    expect(runner.sim!.bodies).toHaveLength(count - 1);
    expect(runner.pick(at.x, at.y)).not.toBe(sun);
    expect(runner.overlay.hover).toBeNull();
    expect((canvas.calls.clearRect ?? 0) - wiped).toBe(1);
    expect(overlay.texts).toContain('Neptune');
    expect(overlay.texts).not.toContain('Sun');
  });

  it('starts from a clean canvas for another scene, angle, zoom, draw distance or theme, and only then', () => {
    const { runner, env, canvas } = make();
    runner.setRunning(true);
    runFor(env, 1);
    /** How often the canvas was wiped (rather than faded) by something and the second after it. */
    const wipes = (change: () => void): number => {
      const before = canvas.calls.clearRect ?? 0;
      change();
      runFor(env, 1);
      return (canvas.calls.clearRect ?? 0) - before;
    };
    expect(wipes(() => {})).toBe(0);
    expect(wipes(() => runner.set('scene', 'solar'))).toBe(1);
    expect(wipes(() => runner.rebuild())).toBe(1);
    expect(wipes(() => runner.rotateBy(30, 0))).toBe(1);
    expect(wipes(() => runner.zoomBy(1.2, 500, 300))).toBe(1);
    expect(wipes(() => runner.resetCamera())).toBe(1);
    expect(wipes(() => runner.set('far', 900))).toBe(1);
    expect(wipes(() => runner.setColors({ ...COLORS, dark: false }))).toBe(1);
    expect(wipes(() => runner.set('names', false))).toBe(0);
  });

  it('draws the trails on a canvas with float pixels, since 8-bit ones stop fading before zero', () => {
    expect(make().canvas.settings).toMatchObject({ colorType: 'float16' });
  });

  it('has bodies arrive in the random sky and not in the solar scenes, until the user chooses', () => {
    const { runner } = make();
    const inflow = () => [runner.controls.inflow, runner.sim!.p.inflow];
    expect(inflow()).toEqual([true, true]);
    runner.set('scene', 'solar');
    expect(inflow()).toEqual([false, false]);
    runner.set('scene', 'orbits');
    expect(inflow()).toEqual([false, false]);
    runner.set('scene', 'drift');
    expect(inflow()).toEqual([true, true]);
    runner.set('scene', 'solar');
    runner.set('inflow', true);
    runner.set('scene', 'orbits');
    expect(inflow()).toEqual([true, true]);
    runner.set('inflow', false);
    runner.set('scene', 'drift');
    expect(inflow()).toEqual([false, false]);
  });

  it('gives the pixels of its canvases back when it is destroyed', () => {
    const { runner, canvas, overlay } = make();
    runner.destroy();
    expect([canvas.width, canvas.height, overlay.width, overlay.height]).toEqual([0, 0, 0, 0]);
  });

  it('throws out a body with a spawn tool, adds the wheel’s speed in depth, and selects it', () => {
    const { runner } = make();
    runner.set('tool', 'planet');
    const before = runner.sim!.bodies.length;
    runner.beginSpawn(300, 300);
    runner.moveSpawn(380, 300);
    runner.addSpawnDepth(40);
    expect(runner.overlay.spawn).toMatchObject({ x0: 300, x: 380, vz: 40 });
    runner.endSpawn(true);
    expect(runner.sim!.bodies).toHaveLength(before + 1);
    const nb = runner.overlay.selected!;
    expect(nb.kind === 'planet' || nb.kind === 'dust').toBe(true);
    expect(nb.vx).toBeGreaterThan(5);
    expect(Math.hypot(nb.vx, nb.vy, nb.vz)).toBeGreaterThan(0.3);
    // Cancelled: nothing is made.
    runner.beginSpawn(300, 300);
    runner.endSpawn(false);
    expect(runner.sim!.bodies).toHaveLength(before + 1);
    expect(runner.overlay.spawn).toBeNull();
  });

  it('turns and zooms the camera, keeps the point under the pointer, and resets', () => {
    const { runner } = make();
    const sim = runner.sim!;
    runner.rotateBy(100, 40);
    expect(sim.view.yaw).toBeCloseTo(-0.5, 9);
    expect(sim.view.pitch).toBeCloseTo(0.2, 9);
    runner.rotateBy(0, 10000);
    expect(sim.view.pitch).toBeCloseTo(1.45, 9);
    runner.resetCamera();
    runner.zoomBy(2, 800, 100);
    expect(sim.view.zoom).toBe(2);
    expect(sim.view.panX).not.toBe(0);
    runner.resetCamera();
    expect(sim.view).toMatchObject({ yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 });
  });

  it('starts a new universe in another scene, keeping the camera', () => {
    const { runner } = make();
    runner.rotateBy(50, 0);
    const yaw = runner.sim!.view.yaw;
    runner.set('scene', 'solar');
    expect(runner.sim!.bodies.some(b => b.name === 'Sun')).toBe(true);
    expect(runner.sim!.bodies.filter(b => b.named)).toHaveLength(8);
    expect(runner.sim!.view.yaw).toBe(yaw);
    runner.set('inflow', false);
    expect(runner.sim!.p.inflow).toBe(false);
    runner.rebuild();
    expect(runner.sim!.bodies.some(b => b.name === 'Sun')).toBe(true);
  });

  it('tells subscribers when something they show changes, and stops after destroy', () => {
    const { runner } = make();
    const seen = vi.fn();
    const off = runner.subscribe(seen);
    runner.select(runner.sim!.bodies[0]!);
    expect(seen).toHaveBeenCalled();
    seen.mockClear();
    off();
    runner.select(null);
    expect(seen).not.toHaveBeenCalled();
    runner.destroy();
    expect(runner.sim).toBeNull();
  });

  it('keeps the universe the size of the page when the page changes size', () => {
    const { runner } = make(1000, 600);
    runner.resize(1400, 900);
    expect(runner.sim!.p.width).toBe(1400);
    expect(runner.sim!.p.height).toBe(900);
    expect(runner.sim!.p.inflowTarget).toBeGreaterThan(200);
  });
});
