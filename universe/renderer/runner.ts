import {
  aimAt,
  nearestBody,
  orbitAround,
  removeBody,
  reverse,
  setKind,
  setMass,
  setSpeed,
  spawn,
  createSim
} from './bodies';
import { unproject, zoomAt } from './camera';
import type { UniverseColors } from './colors';
import { step } from './engine';
import { predictPath } from './predict';
import { drawOverlay, drawScene, isVisible, type Overlay, type ViewSettings } from './render';
import { ensureMoving, seedDrift, seedOrbits, seedSolar } from './seeds';
import type { Body, Kind, Sim } from './types';
import { unit3 } from './vec';

export type SpawnTool = 'none' | 'dust' | 'planet' | 'star' | 'hole';
export type SceneName = 'drift' | 'solar' | 'orbits';
export type SimSpeed = 0.5 | 1 | 2 | 4;

/** What the menus control. */
export interface Controls extends ViewSettings {
  /** The user paused the universe (the camera still moves). */
  paused: boolean;
  speed: SimSpeed;
  tool: SpawnTool;
  scene: SceneName;
  inflow: boolean;
}

/** The most device pixels the canvas may hold: a very large pane, or a high-density screen, draws at a lower resolution. */
const PIXEL_BUDGET = 3_000_000;
/** The lowest resolution it will drop to. */
const MIN_SCALE = 0.5;
/** The physics runs at 60 Hz here (the mock-up's 120 Hz is for the tuning; orbits are stable at half the rate). */
const BACKGROUND_DT = 1 / 60;
/** Frame interval while nothing is being touched (30 fps: the drift is slow). */
const IDLE_FRAME_MS = 1000 / 30;
/** How long the full frame rate lasts after the camera or a body was touched, ms. */
const BOOST_MS = 1500;
/** The prediction is worked out again this often while a body is selected, ms. */
const PREDICTION_MS = 300;
/** Most physics steps run in one frame (a frame gap longer than this is a hidden window, not time to simulate). */
const MAX_STEPS = 12;
const PREDICTION_SECONDS = 40;

/** A context that keeps 16-bit floats per channel (Chromium has it; TypeScript's DOM types do not yet). */
const FLOAT_PIXELS: CanvasRenderingContext2DSettings & { colorType: 'float16' } = {
  colorType: 'float16'
};

/** Bodies arrive from the edges of a random sky; a solar system is a set piece they would flood. */
const arrivesByDefault = (scene: SceneName): boolean => scene === 'drift';

export interface RunnerEnvironment {
  requestFrame: (callback: (time: number) => void) => number;
  cancelFrame: (handle: number) => void;
  devicePixelRatio: () => number;
  seed: () => number;
  /** The clock the frame times are on (the same as the time a frame callback is given). */
  now: () => number;
}

const browserEnvironment: RunnerEnvironment = {
  requestFrame: callback => requestAnimationFrame(callback),
  cancelFrame: handle => cancelAnimationFrame(handle),
  devicePixelRatio: () => window.devicePixelRatio || 1,
  seed: () => Date.now(),
  now: () => performance.now()
};

export interface UniverseRunner {
  readonly sim: Sim | null;
  readonly controls: Controls;
  readonly overlay: Overlay;
  /** Fit the canvases and the world to the pane's size (CSS px). Seeds the first time it has a size. */
  resize: (width: number, height: number) => void;
  setColors: (colors: UniverseColors) => void;
  /** Run the loop, or stop it and leave the last frame on screen. */
  setRunning: (running: boolean) => void;
  destroy: () => void;
  /** Draw one frame now (a theme change, a resize, or a still picture for reduced motion). */
  draw: () => void;
  /** The body at a point of the pane (CSS px, pane coordinates), if any. */
  pick: (x: number, y: number) => Body | null;
  select: (b: Body | null) => void;
  /** A click (no drag) on a body or on empty space: selects, or finishes an aim. */
  click: (b: Body | null) => void;
  beginAim: (mode: 'aim' | 'orbit') => void;
  endAim: () => void;
  setHover: (b: Body | null) => void;
  /** Turn the camera by a pointer drag of (dx, dy) px: the near side follows the pointer. */
  rotateBy: (dx: number, dy: number) => void;
  zoomBy: (factor: number, x: number, y: number) => void;
  resetCamera: () => void;
  /** Throwing out a new body with the tool: begin at a point, follow the pointer, finish (or cancel). */
  beginSpawn: (x: number, y: number) => void;
  moveSpawn: (x: number, y: number) => void;
  addSpawnDepth: (dvz: number) => void;
  endSpawn: (commit: boolean) => void;
  /** Edit the selected body. */
  editKind: (kind: Kind) => void;
  editMass: (m: number) => void;
  editSpeed: (v: number) => void;
  reverseSelected: () => void;
  removeSelected: () => void;
  /** Change a control (a menu choice). */
  set: <K extends keyof Controls>(key: K, value: Controls[K]) => void;
  /** Start a new universe in the chosen scene. */
  rebuild: () => void;
  /** Run at the full frame rate for a while (the camera or a body is being moved). */
  boost: () => void;
  /** Be told when something the UI shows changed (selection, a control, the aim mode). */
  subscribe: (listener: () => void) => () => void;
}

/** The loop that moves the universe and draws it. Plain TypeScript, so it can be tested with stand-in canvases. */
export function createRunner(
  canvas: HTMLCanvasElement,
  overlayCanvas: HTMLCanvasElement,
  initialColors: UniverseColors,
  env: RunnerEnvironment = browserEnvironment
): UniverseRunner {
  // Trails fade by a tenth a frame. With 8 bits a channel that rounds back to the same value near zero, and a faint
  // smudge stays for ever; with floats it does reach zero.
  const ctx = canvas.getContext('2d', FLOAT_PIXELS);
  const octx = overlayCanvas.getContext('2d');
  let colors = initialColors;
  let sim: Sim | null = null;
  let scale = 1;
  let frame = 0;
  let running = false;
  let destroyed = false;
  let last = 0;
  let acc = 0;
  let boostUntil = 0;
  let prediction: Overlay['prediction'] = null;
  let predictedAt = 0;
  let overlayHadContent = false;
  /** What is on the canvas belongs to another view or another universe: the next frame starts from a clean one. */
  let stale = true;
  /** The user set `inflow` by hand, so a scene's own default no longer applies. */
  let inflowChosen = false;
  const listeners = new Set<() => void>();

  const controls: Controls = {
    paused: false,
    speed: 1,
    tool: 'none',
    scene: 'drift',
    inflow: true,
    trails: true,
    names: true,
    near: 0,
    far: 2100
  };
  const overlay: Overlay = {
    selected: null,
    prediction: null,
    aim: false,
    hover: null,
    spawn: null
  };

  const emit = (): void => {
    for (const l of listeners) l();
  };

  const draw = (): void => {
    if (!ctx || !octx || !sim) return;
    // Without trails a frame is wiped and drawn at full strength, which is what a clean start needs.
    drawScene(ctx, sim, colors, stale ? { ...controls, trails: false } : controls, scale);
    stale = false;
    overlay.prediction = prediction;
    const content =
      !!overlay.selected || !!overlay.spawn || (controls.names && sim.bodies.some(b => b.name));
    if (content || overlayHadContent) drawOverlay(octx, sim, colors, controls, overlay, scale);
    overlayHadContent = content;
  };

  const worldParams = (width: number, height: number) => {
    // A pane bigger than the 1000 × 600 the tuning was done at holds more bodies, up to a limit that keeps the cost down.
    const area = Math.min(1.5, Math.max(0.5, (width * height) / (1000 * 600)));
    return { width, height, dt: BACKGROUND_DT, inflowTarget: Math.round(200 * area) };
  };

  const build = (width: number, height: number): void => {
    const next = createSim({
      ...worldParams(width, height),
      seed: env.seed(),
      inflow: controls.inflow,
      maxBodies: 480
    });
    if (controls.scene === 'solar') seedSolar(next);
    else if (controls.scene === 'orbits') seedOrbits(next);
    else seedDrift(next);
    ensureMoving(next, 0.3);
    if (sim) {
      // The camera is the user's: it survives a new universe.
      next.view = sim.view;
    }
    sim = next;
    stale = true;
    overlay.selected = null;
    overlay.hover = null;
    overlay.aim = false;
    overlay.spawn = null;
    prediction = null;
  };

  const select = (b: Body | null): void => {
    overlay.selected = b;
    prediction = null;
    predictedAt = 0;
    emit();
  };

  const endAim = (): void => {
    if (!overlay.aim) return;
    overlay.aim = false;
    emit();
  };

  const tick = (time: number): void => {
    frame = 0;
    if (!running || destroyed) return;
    frame = env.requestFrame(tick);
    if (last === 0) {
      last = time;
      return;
    }
    const elapsed = time - last;
    const fast = time < boostUntil || !!overlay.spawn;
    if (!fast && elapsed < IDLE_FRAME_MS - 6) return;
    last = time;
    if (sim) {
      if (!controls.paused) {
        // Real time × the chosen speed, in fixed steps; a long gap (a hidden window) is dropped, not simulated.
        acc += Math.min(elapsed / 1000, 0.1) * controls.speed;
        let n = 0;
        while (acc >= sim.p.dt && n < MAX_STEPS) {
          step(sim);
          acc -= sim.p.dt;
          n++;
        }
        if (n >= MAX_STEPS) acc = 0;
      }
      const sel = overlay.selected;
      if (sel) {
        if (sel.dead) select(null);
        else if (!prediction || time - predictedAt > PREDICTION_MS) {
          prediction = { ...predictPath(sim, sel, PREDICTION_SECONDS), body: sel };
          predictedAt = time;
        }
      }
    }
    draw();
  };

  const visible = (b: Body): boolean => (sim ? isVisible(sim, controls, b) : false);

  const edit = (fn: (s: Sim, b: Body) => void): void => {
    const b = overlay.selected;
    if (!sim || !b || b.dead) return;
    fn(sim, b);
    prediction = null;
    emit();
  };

  return {
    resize(width, height) {
      if (destroyed || width <= 0 || height <= 0) return;
      scale = Math.max(
        MIN_SCALE,
        Math.min(env.devicePixelRatio(), Math.sqrt(PIXEL_BUDGET / (width * height)))
      );
      for (const c of [canvas, overlayCanvas]) {
        c.width = Math.max(1, Math.round(width * scale));
        c.height = Math.max(1, Math.round(height * scale));
        c.style.width = `${width}px`;
        c.style.height = `${height}px`;
      }
      if (!sim) build(width, height);
      else {
        const wp = worldParams(width, height);
        sim.p.width = wp.width;
        sim.p.height = wp.height;
        sim.p.inflowTarget = wp.inflowTarget;
      }
      stale = true;
      draw();
    },
    setColors(next) {
      colors = next;
      stale = true;
      draw();
    },
    setRunning(next) {
      if (destroyed || next === running) return;
      running = next;
      if (running) {
        last = 0;
        frame = env.requestFrame(tick);
      } else if (frame) {
        env.cancelFrame(frame);
        frame = 0;
      }
    },
    destroy() {
      destroyed = true;
      running = false;
      if (frame) env.cancelFrame(frame);
      frame = 0;
      // The pixels go now, not when the elements are collected.
      for (const c of [canvas, overlayCanvas]) c.width = c.height = 0;
      listeners.clear();
      sim = null;
    },
    draw,
    pick: (x, y) => (sim ? nearestBody(sim, x, y, 8, visible) : null),
    select,
    click(b) {
      if (overlay.aim) {
        const sel = overlay.selected;
        if (b && !b.dead && sel && b !== sel && !sel.dead && sim) {
          if (overlay.aim === 'orbit') orbitAround(sim, sel, b);
          else aimAt(sel, b);
          prediction = null;
        }
        endAim();
        return;
      }
      select(b);
    },
    beginAim(mode) {
      if (!overlay.selected) return;
      overlay.aim = mode;
      emit();
    },
    endAim,
    setHover(b) {
      if (overlay.hover === b) return;
      overlay.hover = b;
      emit();
    },
    rotateBy(dx, dy) {
      if (!sim) return;
      sim.view.yaw -= dx * 0.005;
      sim.view.pitch = Math.max(-1.45, Math.min(1.45, sim.view.pitch + dy * 0.005));
      stale = true;
      boostUntil = env.now() + BOOST_MS;
      if (!running || controls.paused) draw();
    },
    zoomBy(factor, x, y) {
      if (!sim) return;
      zoomAt(sim, factor, x, y);
      stale = true;
      boostUntil = env.now() + BOOST_MS;
      if (!running || controls.paused) draw();
      emit();
    },
    resetCamera() {
      if (!sim) return;
      Object.assign(sim.view, { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 });
      stale = true;
      draw();
      emit();
    },
    beginSpawn(x, y) {
      overlay.spawn = { x0: x, y0: y, x, y, vz: 0 };
      boostUntil = env.now() + BOOST_MS;
    },
    moveSpawn(x, y) {
      if (!overlay.spawn) return;
      overlay.spawn.x = x;
      overlay.spawn.y = y;
    },
    addSpawnDepth(dvz) {
      if (overlay.spawn) overlay.spawn.vz = Math.max(-60, Math.min(60, overlay.spawn.vz + dvz));
    },
    endSpawn(commit) {
      const sp = overlay.spawn;
      overlay.spawn = null;
      if (!sp || !commit || !sim || controls.tool === 'none') return;
      // The drag is a velocity on screen; turn it into a world velocity at the spawn depth.
      const a = unproject(sim, sp.x0, sp.y0, 0);
      const b = unproject(sim, sp.x, sp.y, 0);
      let vx = (b.x - a.x) * 0.35;
      let vy = (b.y - a.y) * 0.35;
      let vz = (b.z - a.z) * 0.35;
      const v = Math.hypot(vx, vy, vz);
      if (v > 60) {
        vx *= 60 / v;
        vy *= 60 / v;
        vz *= 60 / v;
      }
      const nb = spawn(sim, controls.tool, a.x, a.y, vx, vy, a.z);
      if (!nb) return;
      // The wheel's speed in depth: scroll down = away, along the line of sight.
      const near = unproject(sim, sp.x0, sp.y0, -10);
      const d = unit3(near.x - a.x, near.y - a.y, near.z - a.z); // toward the camera
      nb.vx += -sp.vz * d[0];
      nb.vy += -sp.vz * d[1];
      nb.vz += vz - sp.vz * d[2];
      if (Math.hypot(nb.vx, nb.vy, nb.vz) < 0.3) setSpeed(sim, nb, 0.3);
      select(nb); // so you see where it is going
    },
    editKind: kind => edit((s, b) => setKind(s, b, kind)),
    editMass: m => edit((s, b) => setMass(s, b, m)),
    editSpeed: v => edit((s, b) => setSpeed(s, b, v)),
    reverseSelected: () => edit((_s, b) => reverse(b)),
    removeSelected() {
      const b = overlay.selected;
      if (!sim || !b) return;
      removeBody(sim, b);
      if (overlay.hover === b) overlay.hover = null;
      stale = true;
      select(null);
      draw();
    },
    set(key, value) {
      controls[key] = value;
      if (key === 'inflow') {
        inflowChosen = true;
        if (sim) sim.p.inflow = controls.inflow;
      }
      if (key === 'scene') {
        if (!inflowChosen) controls.inflow = arrivesByDefault(controls.scene);
        if (sim) build(sim.p.width, sim.p.height);
      }
      if (key === 'near' || key === 'far') stale = true;
      draw();
      emit();
    },
    rebuild() {
      if (sim) build(sim.p.width, sim.p.height);
      draw();
      emit();
    },
    boost() {
      boostUntil = env.now() + BOOST_MS;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get sim() {
      return sim;
    },
    get controls() {
      return controls;
    },
    get overlay() {
      return overlay;
    }
  };
}
