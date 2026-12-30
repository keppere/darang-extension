import { project } from './camera';
import type { Body, Fx, Kind, Params, Sim, Vec3 } from './types';
import { DEFAULT_PARAMS } from './types';
import { createRandom, perp, randomUnit, unit3 } from './vec';
import { clamp } from '@shared/utils/math';

/** How a rock is painted: a hue picked at random (data for the renderer, not a design colour). */
const TINTS = [12, 24, 35, 48, 190, 205, 160, 275, 330];

export function createSim(opts: Partial<Params> = {}): Sim {
  const p: Params = { ...DEFAULT_PARAMS, ...opts };
  return {
    p,
    rand: createRandom(p.seed),
    bodies: [],
    queue: [],
    fx: [],
    events: [],
    time: 0,
    view: { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 },
    nextId: 1,
    stats: {
      arrived: 0,
      gone: 0,
      merges: 0,
      bounces: 0,
      shatters: 0,
      supernovae: 0,
      disruptions: 0,
      swallowed: 0,
      ignitions: 0
    }
  };
}

export function log(sim: Sim, text: string): void {
  sim.events.unshift({ t: sim.time, text });
  if (sim.events.length > 40) sim.events.length = 40;
}

export function addFx(
  sim: Sim,
  type: Fx['type'],
  at: { x: number; y: number; z: number },
  r: number,
  vr: number,
  life: number,
  color: Vec3
): void {
  sim.fx.push({ type, x: at.x, y: at.y, z: at.z, r, vr, age: 0, life, color });
}

/* ------------------------------------------------------------------ the rules of a body */

export const rockKind = (sim: Sim, m: number): Kind => (m < sim.p.dustMax ? 'dust' : 'planet');
export const giantPhase = (b: Body): number =>
  b.kind === 'star' ? clamp((b.burned - 0.85) / 0.15, 0, 1) : 0;
export const starLifetime = (sim: Sim, m: number): number =>
  m <= sim.p.immortalMass ? Infinity : sim.p.starLife * Math.pow(m / 100, -2.5);

export function radiusOf(sim: Sim, b: Body): number {
  // A named planet keeps its chosen size, scaled with the cube root of any change in its mass.
  if (b.fixedR && b.fixedM && b.kind === 'planet') return b.fixedR * Math.cbrt(b.m / b.fixedM);
  const p = sim.p;
  const c = Math.cbrt(b.m);
  switch (b.kind) {
    case 'hole':
      return Math.max(0.8, (2 * p.G * b.m) / p.c2);
    case 'star':
      return p.starK * c * (1 + 2.2 * giantPhase(b));
    case 'dwarf':
      return 0.6 * p.rockK * c;
    case 'dust':
      return Math.max(0.8, p.rockK * c);
    default:
      return p.rockK * c;
  }
}

/** Energy needed to pull the body apart: 3/5 G m² / r (a uniform sphere). */
export function bindingOf(sim: Sim, b: Body): number {
  return b.kind === 'hole' ? Infinity : (0.6 * sim.p.G * b.m * b.m) / b.r;
}

/** Surface temperature of a star, K: heavier is hotter, a giant is cooler. */
export function starTemp(b: Body): number {
  if (b.tempK && b.kind === 'star') return b.tempK;
  return clamp(2800 * Math.pow(b.m / 60, 0.75) * (1 - 0.45 * giantPhase(b)), 2400, 30000);
}

/** How close two bodies must be to touch (a black hole swallows what comes within its horizon and half the other's size). */
export function reachOf(a: Pick<Body, 'kind' | 'r'>, b: Pick<Body, 'kind' | 'r'>): number {
  if (a.kind === 'hole' && b.kind !== 'hole') return a.r + 0.5 * b.r;
  if (b.kind === 'hole' && a.kind !== 'hole') return b.r + 0.5 * a.r;
  return a.r + b.r;
}

/* ------------------------------------------------------------------ making bodies */

/** `extra` may carry z, vz and any other field. */
export function makeBody(
  sim: Sim,
  kind: Kind,
  m: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
  extra: Partial<Body> = {}
): Body {
  const b: Body = {
    id: sim.nextId++,
    kind,
    m,
    x,
    y,
    z: 0,
    vx,
    vy,
    vz: 0,
    ax: 0,
    ay: 0,
    az: 0,
    px: x,
    py: y,
    pz: 0,
    r: 1,
    heat: 0,
    burned: 0,
    died: -1,
    flare: 0,
    dead: false,
    group: 0,
    graceUntil: 0,
    hue: TINTS[(sim.rand() * TINTS.length) | 0]!,
    sat: 18 + sim.rand() * 40,
    lit: 0.8 + sim.rand() * 0.4,
    ...extra
  };
  b.px = b.x;
  b.py = b.y;
  b.pz = b.z;
  settle(sim, b, true);
  b.r = radiusOf(sim, b);
  return b;
}

export function place(b: Body, x: number, y: number, z: number): void {
  b.x = b.px = x;
  b.y = b.py = y;
  b.z = b.pz = z;
}

/** A body that became something else is no longer the real one it was seeded as: its name, size, ring and temperature go. */
function loseName(b: Body): void {
  b.name = undefined;
  b.named = false;
  b.fixedR = undefined;
  b.fixedM = undefined;
  b.tempK = undefined;
  b.ring = undefined;
}

/** Decide dust / planet / star from the mass (a rock that is heavy enough ignites). */
export function settle(sim: Sim, b: Body, silent: boolean): void {
  if (b.named && b.kind === 'planet' && b.m < sim.p.igniteMass) return; // a real planet stays a planet, however light
  if (b.kind === 'dust' || b.kind === 'planet') {
    if (b.m >= sim.p.igniteMass) {
      b.kind = 'star';
      b.burned = 0;
      loseName(b); // the Earth that burns is not the Earth
      if (!silent) {
        sim.stats.ignitions++;
        log(sim, `#${b.id} grew past ${sim.p.igniteMass} and ignited as a star`);
        addFx(sim, 'flash', b, b.r * 2, 8, 1.2, [255, 200, 140]);
      }
    } else b.kind = rockKind(sim, b.m);
  }
}

export function addBody(
  sim: Sim,
  kind: Kind,
  m: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
  extra: Partial<Body> = {}
): Body {
  const b = makeBody(sim, kind, m, x, y, vx, vy, extra);
  sim.bodies.push(b);
  return b;
}

const SPAWN_MASS: Record<'dust' | 'planet' | 'star' | 'hole', number> = {
  dust: 1,
  planet: 14,
  star: 110,
  hole: 200
};

/** A body thrown out by the user: a usual mass for its kind (± 30%). Null when the universe is full. */
export function spawn(
  sim: Sim,
  kind: 'dust' | 'planet' | 'star' | 'hole',
  x: number,
  y: number,
  vx: number,
  vy: number,
  z: number
): Body | null {
  if (sim.bodies.length >= sim.p.maxBodies) return null;
  const m = SPAWN_MASS[kind] * (0.7 + sim.rand() * 0.7);
  const b = addBody(
    sim,
    kind === 'dust' || kind === 'planet' ? rockKind(sim, m) : kind,
    m,
    x,
    y,
    vx,
    vy,
    { z }
  );
  b.group = sim.nextId++;
  b.graceUntil = sim.time + 0.5;
  return b;
}

/* ------------------------------------------------------------------ where a body has been */

const TRAIL_N = 400; // samples kept per body
const TRAIL_DT = 0.25; // s between samples

/** Remember where the body is (a ring buffer, so it costs nothing to keep and nothing to drop the oldest). */
export function recordTrail(sim: Sim, b: Body): void {
  const t = (b.trail ??= {
    x: new Float32Array(TRAIL_N),
    y: new Float32Array(TRAIL_N),
    z: new Float32Array(TRAIL_N),
    n: 0,
    head: 0,
    at: 0
  });
  t.x[t.head] = b.x;
  t.y[t.head] = b.y;
  t.z[t.head] = b.z;
  t.head = (t.head + 1) % TRAIL_N;
  if (t.n < TRAIL_N) t.n++;
  t.at = sim.time + TRAIL_DT - 1e-6; // (the small allowance stops accumulated rounding from costing a step)
}

/** Where the body has been, oldest first, ending at where it is now. */
export function trailPoints(b: Body): Array<{ x: number; y: number; z: number }> {
  const out: Array<{ x: number; y: number; z: number }> = [];
  const t = b.trail;
  if (t) {
    const start = (t.head - t.n + TRAIL_N) % TRAIL_N;
    for (let i = 0; i < t.n; i++) {
      const j = (start + i) % TRAIL_N;
      out.push({ x: t.x[j]!, y: t.y[j]!, z: t.z[j]! });
    }
  }
  out.push({ x: b.x, y: b.y, z: b.z });
  return out;
}

/* ------------------------------------------------------------------ editing an object */

const DEFAULT_MASS: Record<Kind, number> = { dust: 1, planet: 14, star: 110, dwarf: 60, hole: 200 };

/** Change the mass. A rock or star heavier than the ignition mass ignites; a star past pairMass will burst. */
export function setMass(sim: Sim, b: Body, m: number): void {
  b.m = clamp(m, 1e-5, 1500);
  if (b.kind === 'dust' || b.kind === 'planet') settle(sim, b, false); // a named planet stays a planet, however light
  b.r = radiusOf(sim, b);
}

/** Change the type (and the mass to that type's usual one, unless one is given). */
export function setKind(sim: Sim, b: Body, kind: Kind, mass?: number): void {
  if (kind === b.kind && mass === undefined) return;
  if (kind !== b.kind) loseName(b);
  b.kind = kind;
  b.m = mass ?? DEFAULT_MASS[kind];
  b.heat = 0;
  b.burned = 0;
  b.died = kind === 'dwarf' ? sim.time : -1;
  if (kind === 'dust' || kind === 'planet') settle(sim, b, true);
  b.r = radiusOf(sim, b);
}

/** Set the speed, keeping the direction (nothing is allowed to stand still: at least 0.3 px/s). */
export function setSpeed(sim: Sim, b: Body, v: number): void {
  const cur = Math.hypot(b.vx, b.vy, b.vz);
  const d: Vec3 = cur > 1e-9 ? [b.vx / cur, b.vy / cur, b.vz / cur] : randomUnit(sim.rand);
  const k = clamp(v, 0.3, sim.p.speedMax);
  b.vx = d[0] * k;
  b.vy = d[1] * k;
  b.vz = d[2] * k;
}

/** Point the velocity at another body, keeping the speed (at least 0.3 px/s). */
export function aimAt(b: Body, target: Body): void {
  const d = unit3(target.x - b.x, target.y - b.y, target.z - b.z);
  const k = Math.max(0.3, Math.hypot(b.vx, b.vy, b.vz));
  b.vx = d[0] * k;
  b.vy = d[1] * k;
  b.vz = d[2] * k;
}

export function reverse(b: Body): void {
  b.vx = -b.vx;
  b.vy = -b.vy;
  b.vz = -b.vz;
}

/** Take a body out now, not at the next step: a paused universe has none. */
export function removeBody(sim: Sim, b: Body): void {
  b.dead = true;
  sim.bodies = sim.bodies.filter(other => other !== b);
  log(sim, `${b.name ?? b.kind} #${b.id} was removed`);
}

/**
 * Make `b` orbit `target`: its velocity becomes the target's plus the circular speed there, going the way it was already
 * going around it (or any way, if it was heading straight in or out). The circular speed is the one the proportion of
 * masses and the distance call for: v² = G (M + m) / d.
 */
export function orbitAround(sim: Sim, b: Body, target: Body): void {
  const rx = b.x - target.x;
  const ry = b.y - target.y;
  const rz = b.z - target.z;
  const d = Math.hypot(rx, ry, rz) || 1;
  const u: Vec3 = [rx / d, ry / d, rz / d];
  const rvx = b.vx - target.vx;
  const rvy = b.vy - target.vy;
  const rvz = b.vz - target.vz;
  const dot = rvx * u[0] + rvy * u[1] + rvz * u[2];
  let t: Vec3 = [rvx - dot * u[0], rvy - dot * u[1], rvz - dot * u[2]];
  let tl = Math.hypot(t[0], t[1], t[2]);
  if (tl < 1e-6) {
    t = perp(u)[0];
    tl = 1;
  }
  const soft = sim.p.soft * (b.r + target.r);
  const vc = Math.sqrt((sim.p.G * (target.m + b.m) * d * d) / Math.pow(d * d + soft * soft, 1.5));
  b.vx = target.vx + (t[0] / tl) * vc;
  b.vy = target.vy + (t[1] / tl) * vc;
  b.vz = target.vz + (t[2] / tl) * vc;
}

/* ------------------------------------------------------------------ looking at bodies */

/** The body under the screen point (sx, sy); where several overlap, the one nearest the viewer wins. */
export function nearestBody(
  sim: Sim,
  sx: number,
  sy: number,
  pad = 6,
  visible?: (b: Body) => boolean
): Body | null {
  let best: Body | null = null;
  let bestD = Infinity;
  let bestDepth = Infinity;
  for (const b of sim.bodies) {
    if (visible && !visible(b)) continue;
    const q = project(sim, b);
    if (!q.front) continue;
    const d = Math.hypot(q.x - sx, q.y - sy) - Math.max(b.r * q.s, 2);
    if (d > pad) continue;
    // Two bodies under the pointer: the nearer to the camera (a planet in front of a star), not the one it is deepest inside.
    const hit = d <= 0;
    const bestHit = bestD <= 0;
    const better =
      !best ||
      (hit && !bestHit) ||
      (hit && bestHit && q.depth < bestDepth) ||
      (!hit &&
        !bestHit &&
        (d < bestD - 0.5 || (Math.abs(d - bestD) <= 0.5 && q.depth < bestDepth)));
    if (better) {
      best = b;
      bestD = d;
      bestDepth = q.depth;
    }
  }
  return best;
}

/** A mass for people: 3.6e-4, 0.12, 2.4, 120. */
export function fmtMass(m: number): string {
  return m < 0.01 ? m.toExponential(1) : m < 10 ? m.toPrecision(2) : m.toFixed(0);
}

const KIND_NAME: Record<Kind, string> = {
  dust: 'Dust',
  planet: 'Planet (dark)',
  star: 'Star (burning)',
  dwarf: 'Dark dwarf',
  hole: 'Black hole'
};

export const kindName = (kind: Kind): string => KIND_NAME[kind];

/** The lines of a tooltip for a body. */
export function describe(sim: Sim, b: Body): string[] {
  const speed = Math.hypot(b.vx, b.vy, b.vz);
  const vesc = Math.sqrt((2 * sim.p.G * b.m) / b.r);
  const q = project(sim, b);
  const depth = q.front
    ? `${Math.round(q.dist)} px from you (drawn ${(q.s * 100).toFixed(0)}%)`
    : 'behind you';
  const lines = [
    `${b.name ? b.name + ' · ' : ''}${KIND_NAME[b.kind]}  #${b.id}`,
    `mass ${fmtMass(b.m)}   speed ${speed.toFixed(1)} px/s`,
    `escape speed ${vesc.toFixed(1)} px/s`,
    depth
  ];
  if (b.kind === 'star') {
    const left =
      b.m <= sim.p.immortalMass
        ? 'burns for ever'
        : `fuel left ${Math.max(0, 100 - b.burned * 100).toFixed(0)}%`;
    lines.push(`${Math.round(starTemp(b))} K   ${left}`);
  }
  if (b.kind !== 'hole') {
    lines.push(
      `heat ${((100 * b.heat) / bindingOf(sim, b)).toFixed(0)}% of what holds it together`
    );
  }
  return lines;
}

export interface Totals {
  mass: number;
  px: number;
  py: number;
  pz: number;
  ke: number;
  pe: number;
  energy: number;
  count: number;
  byKind: Record<Kind, number>;
}

/** The sums the checks and the HUD read: mass, momentum, energy and how many of each kind. */
export function totals(sim: Sim): Totals {
  let mass = 0;
  let px = 0;
  let py = 0;
  let pz = 0;
  let ke = 0;
  let pe = 0;
  const byKind: Record<Kind, number> = { dust: 0, planet: 0, star: 0, dwarf: 0, hole: 0 };
  const bs = sim.bodies;
  for (let i = 0; i < bs.length; i++) {
    const a = bs[i]!;
    mass += a.m;
    px += a.m * a.vx;
    py += a.m * a.vy;
    pz += a.m * a.vz;
    ke += 0.5 * a.m * (a.vx * a.vx + a.vy * a.vy + a.vz * a.vz);
    byKind[a.kind]++;
    for (let j = i + 1; j < bs.length; j++) {
      const b = bs[j]!;
      const s = sim.p.soft * (a.r + b.r);
      pe -=
        (sim.p.G * a.m * b.m) /
        Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 + s * s);
    }
  }
  return { mass, px, py, pz, ke, pe, energy: ke + pe, count: bs.length, byKind };
}
