import {
  addFx,
  bindingOf,
  log,
  makeBody,
  place,
  radiusOf,
  reachOf,
  recordTrail,
  rockKind,
  settle,
  starLifetime,
  starTemp
} from './bodies';
import { isOutside } from './camera';
import { arrive } from './seeds';
import type { Body, Sim, Vec3 } from './types';
import { coneDir, perp, randomUnit, rgbOfKelvin, TWO_PI, unit3 } from './vec';
import { clamp } from '@shared/utils/math';

/**
 * The physics of the Home universe.
 *
 *   gravity     F = G m1 m2 / (r² + s²) in 3D (Plummer-softened, s = 0.35 × the two radii), O(N²)
 *   integrator  kick-drift-kick leapfrog at a fixed dt (symplectic, so orbits do not spiral)
 *   contact     a swept sphere test (closest approach inside the step), so a fast body cannot tunnel
 *   merge       when the pair is gravitationally bound at contact: ½ μ v² < G m1 m2 / (r1 + r2)  (v < v_escape)
 *   too fast    bounce (inelastic) or, above `shatterRatio` × the smaller body's binding energy, shatter it
 *   ejecta      a big merge (M ≥ ejectaMinMass) at v/v_esc ≥ 0.3 throws fragments; momentum is conserved exactly and
 *               their energy is capped at half the impact energy
 *   heat        the energy a collision dissipates is kept as heat (cools with coolTau); heat ≥ binding energy
 *               (3/5 G m² / r) means nothing holds the body together, so it blows apart
 *   stars       a planet ≥ igniteMass ignites. A star above immortalMass burns its fuel (life ∝ m^-2.5), swells into a
 *               giant, then m ≥ supernovaMass: supernova → black hole; below it: sheds half and becomes a dark dwarf. A
 *               lighter star burns for ever. m ≥ pairMass bursts at once (no remnant); a dwarf ≥ dwarfMax blows up
 *   black hole  radius is the horizon 2 G m / c²; whatever gets within horizon + ½ its own radius is swallowed
 *   boundary    no walls and no bounce: a body that leaves the picture is gone for good (see `isOutside`)
 */

/* ------------------------------------------------------------------ forces */

function accelerate(sim: Sim): void {
  const p = sim.p;
  const bs = sim.bodies;
  const n = bs.length;
  for (let i = 0; i < n; i++) {
    const b = bs[i]!;
    b.ax = 0;
    b.ay = 0;
    b.az = 0;
  }
  const G = p.G;
  const soft = p.soft;
  for (let i = 0; i < n; i++) {
    const a = bs[i]!;
    const ax = a.x;
    const ay = a.y;
    const az = a.z;
    const ar = a.r;
    const am = a.m;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let j = i + 1; j < n; j++) {
      const b = bs[j]!;
      const dx = b.x - ax;
      const dy = b.y - ay;
      const dz = b.z - az;
      const sr = soft * (ar + b.r);
      const q = dx * dx + dy * dy + dz * dz + sr * sr;
      const inv = G / (q * Math.sqrt(q));
      const fa = b.m * inv;
      const fb = am * inv;
      fx += dx * fa;
      fy += dy * fa;
      fz += dz * fa;
      b.ax -= dx * fb;
      b.ay -= dy * fb;
      b.az -= dz * fb;
    }
    a.ax += fx;
    a.ay += fy;
    a.az += fz;
  }
}

/* ------------------------------------------------------------------ the step */

/** Advance the universe by one fixed step (kick, drift, kick), then collisions, stellar life, inflow and the edge. */
export function step(sim: Sim, dtIn?: number): void {
  const p = sim.p;
  const dt = dtIn ?? p.dt;
  const bs = sim.bodies;

  accelerate(sim);
  for (const b of bs) {
    b.vx += 0.5 * dt * b.ax;
    b.vy += 0.5 * dt * b.ay;
    b.vz += 0.5 * dt * b.az;
    b.px = b.x;
    b.py = b.y;
    b.pz = b.z;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
  }
  accelerate(sim);
  for (const b of bs) {
    b.vx += 0.5 * dt * b.ax;
    b.vy += 0.5 * dt * b.ay;
    b.vz += 0.5 * dt * b.az;
    const v = Math.hypot(b.vx, b.vy, b.vz);
    if (v > p.speedMax) {
      b.vx *= p.speedMax / v;
      b.vy *= p.speedMax / v;
      b.vz *= p.speedMax / v;
    }
  }

  for (const b of bs) if (!b.trail || sim.time >= b.trail.at) recordTrail(sim, b);
  if (p.bounds) leave(sim);
  if (p.inflow) arrive(sim, dt);
  collisions(sim);
  lifecycle(sim, dt);

  sim.bodies = sim.bodies.filter(b => !b.dead).concat(sim.queue);
  sim.queue = [];
  if (sim.bodies.length > p.softCap) sweepDust(sim);

  for (const f of sim.fx) {
    f.age += dt;
    f.r += f.vr * dt;
  }
  if (sim.fx.length) sim.fx = sim.fx.filter(f => f.age < f.life);
  sim.time += dt;
}

/** A body that has left the universe is removed (and, if it was a big one, said so). */
function leave(sim: Sim): void {
  for (const b of sim.bodies) {
    if (b.dead || !isOutside(sim, b)) continue;
    b.dead = true;
    sim.stats.gone++;
    if (b.named || b.m >= 20) {
      log(
        sim,
        `${b.name ?? b.kind} #${b.id} (${b.m < 10 ? b.m.toPrecision(2) : b.m.toFixed(0)}) left the universe`
      );
    }
  }
}

/** Over the soft cap, the lightest loose dust drifts off as gas (mass leaves the ledger; nothing else changes). */
function sweepDust(sim: Sim): void {
  const dust = sim.bodies.filter(b => b.kind === 'dust').sort((a, b) => a.m - b.m);
  let extra = sim.bodies.length - sim.p.softCap;
  for (const d of dust) {
    if (extra-- <= 0) break;
    d.dead = true;
  }
  sim.bodies = sim.bodies.filter(b => !b.dead);
}

/* ------------------------------------------------------------------ stars and explosions */

function lifecycle(sim: Sim, dt: number): void {
  const p = sim.p;
  const cool = Math.exp(-dt / p.coolTau);
  const flare = Math.exp(-dt / 8);
  for (const b of sim.bodies) {
    if (b.dead) continue;
    b.heat *= cool;
    b.flare *= flare;
    if (b.kind === 'star') {
      b.burned += dt / starLifetime(sim, b.m);
      b.r = radiusOf(sim, b);
    }
  }
  // Fates, after the loop above, because they spawn bodies and change kinds.
  for (const b of sim.bodies) {
    if (b.dead || b.kind === 'hole') continue;
    if (b.kind === 'star' && b.m >= p.pairMass) {
      log(
        sim,
        `Star #${b.id} (${b.m.toFixed(0)}) is too big to hold itself together and blew apart`
      );
      sim.stats.supernovae++;
      boom(sim, b, 'pair');
    } else if (b.kind === 'dwarf' && b.m >= p.dwarfMax) {
      log(sim, `Dwarf #${b.id} (${b.m.toFixed(0)}) passed its limit: type Ia explosion`);
      sim.stats.supernovae++;
      boom(sim, b, 'ia');
    } else if (b.kind === 'star' && b.burned >= 1) {
      endOfLife(sim, b);
    } else if (b.m >= 2 && b.heat >= bindingOf(sim, b)) {
      log(
        sim,
        `#${b.id} (${b.m.toFixed(0)}) took more heat than its gravity can hold and blew apart`
      );
      sim.stats.disruptions++;
      boom(sim, b, 'disrupt');
    }
  }
}

function endOfLife(sim: Sim, b: Body): void {
  if (b.m >= sim.p.supernovaMass) {
    log(sim, `Star #${b.id} (${b.m.toFixed(0)}) ran out of fuel: supernova, black hole left`);
    sim.stats.supernovae++;
    boom(sim, b, 'supernova');
  } else {
    b.kind = 'dwarf';
    b.m *= 0.5; // the outer half drifts away as gas
    b.died = sim.time;
    b.burned = 1;
    b.r = radiusOf(sim, b);
    log(sim, `Star #${b.id} ran out of fuel and shrank to a dark dwarf (${b.m.toFixed(0)})`);
    addFx(sim, 'ring', b, b.r, 14, 4, [140, 190, 255]);
  }
}

type BoomMode = 'supernova' | 'pair' | 'ia' | 'disrupt';

/** Blow a body apart. Fragments carry the lost mass; momentum is conserved (zero in the body's own frame). */
export function boom(sim: Sim, b: Body, mode: BoomMode): void {
  const p = sim.p;
  const rand = sim.rand;
  const M = b.m;
  const gid = sim.nextId++;
  const vesc = Math.sqrt((2 * p.G * M) / b.r);
  let remnant = 0;
  let ejFrac = 1;
  let u0: number;
  if (mode === 'supernova') {
    remnant = 0.35 * M;
    ejFrac = 0.65;
    u0 = 28 + 8 * Math.sqrt(M / 100);
  } else if (mode === 'pair') u0 = 40 + 8 * Math.sqrt(M / 100);
  else if (mode === 'ia') u0 = 36;
  else {
    u0 = clamp(
      Math.sqrt(0.4 * vesc * vesc + (2 * Math.max(0, b.heat - bindingOf(sim, b))) / M),
      8,
      80
    );
  }

  const ejecta = M * ejFrac;
  const room = p.maxBodies - (sim.bodies.length + sim.queue.length) + (remnant > 0 ? 0 : 1);
  const n = Math.max(1, Math.min(clamp(Math.ceil(ejecta / 35), 5, 14), room));
  const w: number[] = [];
  let ws = 0;
  for (let i = 0; i < n; i++) {
    const wi = -Math.log(1 - rand()) + 0.4;
    w.push(wi);
    ws += wi;
  }
  // Directions spread evenly over a sphere (a Fibonacci spiral, turned at random), with a little jitter.
  const axis = randomUnit(rand);
  const [e1, e2] = perp(axis);
  const phi0 = rand() * TWO_PI;
  const frags: Array<{ m: number; dir: Vec3; ux: number; uy: number; uz: number }> = [];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < n; i++) {
    const yv = 1 - (2 * (i + 0.5)) / n;
    const rho = Math.sqrt(Math.max(0, 1 - yv * yv));
    const th = phi0 + i * 2.399963;
    const c = Math.cos(th) * rho;
    const s = Math.sin(th) * rho;
    const jit = randomUnit(rand);
    const d = unit3(
      c * e1[0] + s * e2[0] + yv * axis[0] + 0.25 * jit[0],
      c * e1[1] + s * e2[1] + yv * axis[1] + 0.25 * jit[1],
      c * e1[2] + s * e2[2] + yv * axis[2] + 0.25 * jit[2]
    );
    const m = (ejecta * w[i]!) / ws;
    const u = u0 * (0.7 + 0.6 * rand());
    frags.push({ m, dir: d, ux: d[0] * u, uy: d[1] * u, uz: d[2] * u });
    sx += m * d[0] * u;
    sy += m * d[1] * u;
    sz += m * d[2] * u;
  }
  // Zero total momentum in the body's own frame.
  let remV: Vec3 = [0, 0, 0];
  if (remnant > 0) remV = [-sx / remnant, -sy / remnant, -sz / remnant];
  else {
    for (const f of frags) {
      f.ux -= sx / ejecta;
      f.uy -= sy / ejecta;
      f.uz -= sz / ejecta;
    }
  }
  for (const f of frags) {
    const fb = makeBody(sim, 'planet', f.m, b.x, b.y, b.vx + f.ux, b.vy + f.uy, {
      z: b.z,
      vz: b.vz + f.uz,
      group: gid,
      graceUntil: sim.time + 0.8
    });
    const d = b.r * 0.4 + fb.r + 0.5;
    place(fb, b.x + f.dir[0] * d, b.y + f.dir[1] * d, b.z + f.dir[2] * d);
    sim.queue.push(fb);
  }
  const color: Vec3 = b.kind === 'star' ? rgbOfKelvin(starTemp(b)) : [255, 170, 110];
  addFx(sim, 'flash', b, b.r * 2, 30, 1.1, color);
  addFx(sim, 'ring', b, b.r, u0, 3, color);
  if (remnant > 0) {
    b.kind = 'hole';
    b.m = remnant;
    b.vx += remV[0];
    b.vy += remV[1];
    b.vz += remV[2];
    b.heat = 0;
    b.burned = 1;
    b.flare = remnant;
    b.group = gid;
    b.graceUntil = sim.time + 0.8;
    b.r = radiusOf(sim, b);
  } else {
    b.dead = true;
  }
}

/* ------------------------------------------------------------------ collisions */

function collisions(sim: Sim): void {
  const bs = sim.bodies;
  const n = bs.length;
  for (let i = 0; i < n; i++) {
    const a = bs[i]!;
    if (a.dead) continue;
    for (let j = i + 1; j < n; j++) {
      const b = bs[j]!;
      if (b.dead || a.dead) continue;
      if (a.group && a.group === b.group && sim.time < a.graceUntil) continue;
      const reach = reachOf(a, b);
      // Cheap early exit: farther apart on any axis than the reach plus the most two bodies can close in one step.
      const lim = reach + 8;
      const ex = b.x - a.x;
      if (ex > lim || ex < -lim) continue;
      const ey = b.y - a.y;
      if (ey > lim || ey < -lim) continue;
      const ez = b.z - a.z;
      if (ez > lim || ez < -lim) continue;
      const rx0 = b.px - a.px;
      const ry0 = b.py - a.py;
      const rz0 = b.pz - a.pz;
      const dx = b.x - a.x - rx0;
      const dy = b.y - a.y - ry0;
      const dz = b.z - a.z - rz0;
      const L2 = dx * dx + dy * dy + dz * dz;
      const t = L2 > 1e-12 ? clamp(-(rx0 * dx + ry0 * dy + rz0 * dz) / L2, 0, 1) : 1;
      const cx = rx0 + dx * t;
      const cy = ry0 + dy * t;
      const cz = rz0 + dz * t;
      if (cx * cx + cy * cy + cz * cz >= reach * reach) continue;
      resolve(sim, a, b);
      if (a.dead) break;
    }
  }
}

function resolve(sim: Sim, a: Body, b: Body): void {
  if (a.kind === 'hole' || b.kind === 'hole') {
    absorb(sim, a, b);
    return;
  }
  const M = a.m + b.m;
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const rvz = b.vz - a.vz;
  const vrel2 = rvx * rvx + rvy * rvy + rvz * rvz;
  const vesc2 = (2 * sim.p.G * M) / (a.r + b.r);
  if (vrel2 < vesc2) mergeBodies(sim, a, b);
  else hardImpact(sim, a, b);
}

function mergeBodies(sim: Sim, a: Body, b: Body): void {
  const p = sim.p;
  const rand = sim.rand;
  const big = a.m >= b.m ? a : b;
  const small = big === a ? b : a;
  const M = a.m + b.m;
  const mu = (a.m * b.m) / M;
  const vcm: Vec3 = [
    (a.m * a.vx + b.m * b.vx) / M,
    (a.m * a.vy + b.m * b.vy) / M,
    (a.m * a.vz + b.m * b.vz) / M
  ];
  const xcm = (a.m * a.x + b.m * b.x) / M;
  const ycm = (a.m * a.y + b.m * b.y) / M;
  const zcm = (a.m * a.z + b.m * b.z) / M;
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const rvz = b.vz - a.vz;
  const vrel = Math.hypot(rvx, rvy, rvz);
  const KE = 0.5 * mu * vrel * vrel;
  const vesc = Math.sqrt((2 * p.G * M) / (a.r + b.r));
  const eps = vrel / vesc;

  // What it becomes.
  const fuel = (b.kind === 'star' ? b.m * b.burned : 0) + (a.kind === 'star' ? a.m * a.burned : 0);
  let kind: Body['kind'];
  if (a.kind === 'star' || b.kind === 'star') kind = 'star';
  else if (a.kind === 'dwarf' || b.kind === 'dwarf') kind = 'dwarf';
  else kind = rockKind(sim, M);
  const heat0 = a.heat + b.heat;

  big.m = M;
  big.kind = kind;
  place(big, xcm, ycm, zcm);
  big.vx = vcm[0];
  big.vy = vcm[1];
  big.vz = vcm[2];
  big.burned = kind === 'star' ? fuel / M : kind === 'dwarf' ? 1 : 0;
  big.r = radiusOf(sim, big);

  // Ejecta from a big, fast-ish merge.
  let ejected = 0;
  let Eej = 0;
  const room = p.maxBodies - sim.bodies.length - sim.queue.length;
  if (M >= p.ejectaMinMass && eps >= 0.3) {
    const frac = Math.min(0.12, 0.12 * eps * eps);
    const n = Math.max(2, Math.min(2 + Math.floor(eps * 3), room));
    const total = frac * M;
    const mf = total / n;
    if (mf >= 0.4 && room >= n) {
      const Mrem = M - total;
      const Rn = radiusOf(sim, { ...big, m: Mrem });
      const vescN = Math.sqrt((2 * p.G * Mrem) / Rn);
      const fwd: Vec3 = vrel > 1e-9 ? [rvx / vrel, rvy / vrel, rvz / vrel] : randomUnit(rand);
      const gid = sim.nextId++;
      const frags: Array<{ dir: Vec3; u: number }> = [];
      let E = 0;
      for (let i = 0; i < n; i++) {
        const axis: Vec3 = rand() < 0.3 ? [-fwd[0], -fwd[1], -fwd[2]] : fwd;
        const dir = coneDir(rand, axis, 1.2);
        const u = vescN * (0.8 + 0.5 * rand());
        frags.push({ dir, u });
        E += 0.5 * mf * u * u;
      }
      const scale = E > 0.5 * KE ? Math.sqrt((0.5 * KE) / E) : 1;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const f of frags) {
        f.u *= scale;
        sx += mf * f.u * f.dir[0];
        sy += mf * f.u * f.dir[1];
        sz += mf * f.u * f.dir[2];
        Eej += 0.5 * mf * f.u * f.u;
      }
      for (const f of frags) {
        const fb = makeBody(
          sim,
          'planet',
          mf,
          xcm,
          ycm,
          vcm[0] + f.u * f.dir[0],
          vcm[1] + f.u * f.dir[1],
          { z: zcm, vz: vcm[2] + f.u * f.dir[2], group: gid, graceUntil: sim.time + 0.8 }
        );
        const d = Rn + fb.r + 0.5;
        place(fb, xcm + f.dir[0] * d, ycm + f.dir[1] * d, zcm + f.dir[2] * d);
        sim.queue.push(fb);
      }
      big.m = Mrem;
      big.vx = vcm[0] - sx / Mrem;
      big.vy = vcm[1] - sy / Mrem;
      big.vz = vcm[2] - sz / Mrem;
      big.group = gid;
      big.graceUntil = sim.time + 0.8;
      ejected = total;
      big.r = radiusOf(sim, big);
    }
  }
  big.heat = heat0 + KE - Eej;
  const before = big.kind;
  settle(sim, big, false);
  if (before !== big.kind) big.r = radiusOf(sim, big);

  small.dead = true;
  sim.stats.merges++;
  addFx(sim, 'flash', big, big.r * 1.4, 10, 0.5, [255, 220, 170]);
  if (M >= 40 || ejected > 0) {
    log(
      sim,
      `#${a.id} + #${b.id} merged into ${big.m.toFixed(0)}${ejected > 0 ? `, threw off ${ejected.toFixed(1)}` : ''}`
    );
  }
}

function hardImpact(sim: Sim, a: Body, b: Body): void {
  const p = sim.p;
  const M = a.m + b.m;
  let nx = b.x - a.x;
  let ny = b.y - a.y;
  let nz = b.z - a.z;
  let d = Math.hypot(nx, ny, nz);
  if (d < 1e-6) {
    nx = 1;
    ny = 0;
    nz = 0;
    d = 1;
  }
  nx /= d;
  ny /= d;
  nz /= d;
  // Push the overlap apart, the lighter body moves more.
  const overlap = a.r + b.r - d;
  if (overlap > 0) {
    const ka = overlap * (b.m / M);
    const kb = overlap * (a.m / M);
    a.x -= nx * ka;
    a.y -= ny * ka;
    a.z -= nz * ka;
    b.x += nx * kb;
    b.y += ny * kb;
    b.z += nz * kb;
  }
  const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
  if (vn >= 0) return; // already leaving
  const mu = (a.m * b.m) / M;
  const KEn = 0.5 * mu * vn * vn;
  const small = a.m <= b.m ? a : b;
  const R = KEn / bindingOf(sim, small);
  // Dust (< 2) is too small to break into pieces, so it only bounces.
  if (
    R >= p.shatterRatio &&
    small.m >= 2 &&
    p.maxBodies - sim.bodies.length - sim.queue.length >= 3
  ) {
    shatter(sim, small, small === a ? b : a, KEn, R);
    return;
  }
  const e = p.restitution;
  const J = (-(1 + e) * vn) / (1 / a.m + 1 / b.m);
  a.vx -= (J / a.m) * nx;
  a.vy -= (J / a.m) * ny;
  a.vz -= (J / a.m) * nz;
  b.vx += (J / b.m) * nx;
  b.vy += (J / b.m) * ny;
  b.vz += (J / b.m) * nz;
  const lost = 0.5 * mu * (1 - e * e) * vn * vn;
  const warm = 0.25; // most of what a bounce loses leaves as light and sound; a quarter stays as heat
  a.heat += warm * lost * (b.m / M);
  b.heat += warm * lost * (a.m / M);
  sim.stats.bounces++;
  addFx(
    sim,
    'flash',
    { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 },
    2 + R * 3,
    8,
    0.4,
    [255, 170, 110]
  );
}

/** The smaller body is destroyed by a hit far above its binding energy. */
function shatter(sim: Sim, s: Body, l: Body, KEn: number, R: number): void {
  const p = sim.p;
  const rand = sim.rand;
  const accrete = 0.35 * s.m;
  const fragMass = s.m - accrete;
  const room = p.maxBodies - sim.bodies.length - sim.queue.length;
  const n = Math.max(2, Math.min(clamp(3 + Math.floor(R), 3, 8), room, Math.floor(fragMass / 0.4)));
  const Pt: Vec3 = [s.m * s.vx + l.m * l.vx, s.m * s.vy + l.m * l.vy, s.m * s.vz + l.m * l.vz];
  const gid = sim.nextId++;
  // Debris sprays away from the impact point (outward from the big body), not back into it.
  const od = unit3(s.x - l.x, s.y - l.y, s.z - l.z);
  const uf = clamp(Math.sqrt((2 * 0.35 * KEn) / fragMass), 8, 100);
  const w: number[] = [];
  let ws = 0;
  for (let i = 0; i < n; i++) {
    const wi = -Math.log(1 - rand()) + 0.5;
    w.push(wi);
    ws += wi;
  }
  const vb: Vec3 = [
    l.vx + 0.15 * (s.vx - l.vx),
    l.vy + 0.15 * (s.vy - l.vy),
    l.vz + 0.15 * (s.vz - l.vz)
  ];
  let pf: Vec3 = [0, 0, 0];
  const made: Body[] = [];
  const dirs: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const m = (fragMass * w[i]!) / ws;
    const dir = coneDir(rand, od, 1.1);
    const u = uf * (0.5 + rand());
    const v: Vec3 = [vb[0] + dir[0] * u, vb[1] + dir[1] * u, vb[2] + dir[2] * u];
    const fb = makeBody(sim, 'dust', m, s.x, s.y, v[0], v[1], {
      z: s.z,
      vz: v[2],
      group: gid,
      graceUntil: sim.time + 0.8
    });
    made.push(fb);
    dirs.push(dir);
    pf = [pf[0] + m * v[0], pf[1] + m * v[1], pf[2] + m * v[2]];
  }
  const mBefore = l.m;
  const Mnew = l.m + accrete;
  l.vx = (Pt[0] - pf[0]) / Mnew;
  l.vy = (Pt[1] - pf[1]) / Mnew;
  l.vz = (Pt[2] - pf[2]) / Mnew;
  l.m = Mnew;
  l.heat += s.heat + 0.2 * KEn;
  l.r = radiusOf(sim, l);
  const before = l.kind;
  settle(sim, l, false);
  if (before !== l.kind) l.r = radiusOf(sim, l);
  // The big body has taken on mass and may have grown: set the fragments around its new surface, and give it the
  // fragments' group so it does not swallow them in the next step.
  l.group = gid;
  l.graceUntil = sim.time + 0.8;
  made.forEach((fb, i) => {
    const dir = dirs[i]!;
    const d = l.r + fb.r + 0.5;
    place(fb, l.x + dir[0] * d, l.y + dir[1] * d, l.z + dir[2] * d);
    sim.queue.push(fb);
  });
  s.dead = true;
  sim.stats.shatters++;
  addFx(sim, 'flash', s, 4 + R, 25, 0.7, [255, 190, 130]);
  log(
    sim,
    `#${s.id} (${s.m.toFixed(0)}) hit #${l.id} at ${Math.sqrt((2 * KEn) / ((s.m * mBefore) / (s.m + mBefore))).toFixed(0)} px/s and shattered`
  );
}

/** A black hole swallows whatever reaches it; momentum is conserved. */
function absorb(sim: Sim, a: Body, b: Body): void {
  const h = a.kind === 'hole' && (b.kind !== 'hole' || a.m >= b.m) ? a : b;
  const o = h === a ? b : a;
  const M = h.m + o.m;
  h.vx = (h.m * h.vx + o.m * o.vx) / M;
  h.vy = (h.m * h.vy + o.m * o.vy) / M;
  h.vz = (h.m * h.vz + o.m * o.vz) / M;
  place(h, (h.m * h.x + o.m * o.x) / M, (h.m * h.y + o.m * o.y) / M, (h.m * h.z + o.m * o.z) / M);
  h.flare += o.m;
  h.m = M;
  h.r = radiusOf(sim, h);
  o.dead = true;
  sim.stats.swallowed++;
  addFx(sim, 'flash', h, h.r * 2, 6, 0.6, [255, 160, 90]);
  if (o.kind === 'hole') {
    log(sim, `Two black holes merged into ${M.toFixed(0)}`);
    addFx(sim, 'ring', h, h.r, 40, 2.5, [200, 170, 255]);
  } else if (o.m >= 20) {
    log(sim, `Black hole #${h.id} swallowed #${o.id} (${o.kind}, ${o.m.toFixed(0)})`);
  }
}
