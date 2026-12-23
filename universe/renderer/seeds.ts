import { addBody, log, makeBody, place } from './bodies';
import type { Body, Sim, Vec3 } from './types';
import { gauss, randomUnit, TWO_PI, unit3 } from './vec';
import { clamp } from '@shared/utils/math';

const DEG = Math.PI / 180;

/** Nothing is at rest: any body slower than `min` px/s is given a push in a random direction. */
export function ensureMoving(sim: Sim, min: number): void {
  for (const b of sim.bodies) {
    if (Math.hypot(b.vx, b.vy, b.vz) >= min) continue;
    const d = randomUnit(sim.rand);
    const k = min * (1 + sim.rand());
    b.vx += d[0] * k;
    b.vy += d[1] * k;
    b.vz += d[2] * k;
  }
}

/** A free spot inside the universe: a depth, then a point on screen at that depth at the farthest zoom-out. */
function freeSpot(sim: Sim, margin: number): { x: number; y: number; z: number } {
  const { width: W, height: H, zMax } = sim.p;
  let x = W / 2;
  let y = H / 2;
  let z = 0;
  for (let t = 0; t < 200; t++) {
    z = clamp(250 + gauss(sim.rand) * 300, -300, Math.min(1100, zMax - 100)); // mostly in front of the camera, some far away
    const k = (sim.p.focal + z) / sim.p.focal / sim.p.zoomMin; // the whole universe, not only the default view
    x = W / 2 + (-0.45 + 0.9 * sim.rand()) * W * k;
    y = H / 2 + (-0.45 + 0.9 * sim.rand()) * H * k;
    if (sim.bodies.every(b => Math.hypot(b.x - x, b.y - y, b.z - z) > b.r + margin)) break;
  }
  return { x, y, z };
}

/**
 * Put a ladder of planets in orbit around `star` (a star or a black hole): near-circular orbits in one plane, all going
 * the same way. `tilt` turns the plane about the x axis, so the planets swing toward and away from the viewer. Each orbit
 * is about 2.5 times the one inside, far enough apart (several mutual Hill radii) that the planets do not pull each other
 * out of line. A planet whose Hill sphere (the region where its own gravity beats the star's) is large enough also gets a
 * moon, at 0.4 of the Hill radius, where moons are stable. Orbits are circular in the softened force the simulation
 * really uses, and the satellites' momentum is cancelled in the star, so the whole system keeps the star's own drift.
 */
export function addSatellites(
  sim: Sim,
  star: Body,
  aMax: number,
  maxPlanets: number,
  tilt: number
): { planets: number; moons: number } {
  const r = sim.rand;
  const G = sim.p.G;
  const M = star.m;
  const e1: Vec3 = [1, 0, 0];
  const e2: Vec3 = [0, Math.cos(tilt), Math.sin(tilt)];
  const circular = (Mc: number, mc: number, a: number, rc: number, rs: number): number => {
    const soft = sim.p.soft * (rc + rs);
    return Math.sqrt((G * (Mc + mc) * a * a) / Math.pow(a * a + soft * soft, 1.5));
  };
  const inPlane = (c: number, s: number): { radial: Vec3; tang: Vec3 } => ({
    radial: [c * e1[0] + s * e2[0], c * e1[1] + s * e2[1], c * e1[2] + s * e2[2]],
    tang: [-s * e1[0] + c * e2[0], -s * e1[1] + c * e2[1], -s * e1[2] + c * e2[2]]
  });
  let a = Math.max(34, star.r * 2.4 + 10);
  let p: Vec3 = [0, 0, 0];
  let planets = 0;
  let moons = 0;
  for (let i = 0; i < maxPlanets && a <= aMax; i++) {
    const m = 1.8 + r() * 1.4;
    const rp = Math.cbrt(m) * sim.p.rockK;
    const ph = r() * TWO_PI;
    const v = circular(M, m, a, star.r, rp) * (0.995 + r() * 0.01);
    const { radial, tang } = inPlane(Math.cos(ph), Math.sin(ph));
    const pos: Vec3 = [star.x + a * radial[0], star.y + a * radial[1], star.z + a * radial[2]];
    const vel: Vec3 = [star.vx + v * tang[0], star.vy + v * tang[1], star.vz + v * tang[2]];
    let carried = m; // the mass whose momentum the star must cancel (a planet and its moon)
    const hill = a * Math.cbrt(m / (3 * M));
    if (hill > 3 * (rp + 2)) {
      // A moon, in the same plane, going the same way, with the pair's centre of mass on the planet's orbit.
      const mm = 0.3;
      const am = 0.4 * hill;
      const rm = Math.max(0.8, Math.cbrt(mm) * sim.p.rockK);
      const vm = circular(m, mm, am, rp, rm);
      const phm = r() * TWO_PI;
      const { radial: mr, tang: mt } = inPlane(Math.cos(phm), Math.sin(phm));
      const fp = mm / (m + mm); // the planet's share of the pair's motion
      const fm = m / (m + mm);
      addBody(
        sim,
        'planet',
        m,
        pos[0] - fp * am * mr[0],
        pos[1] - fp * am * mr[1],
        vel[0] - fp * vm * mt[0],
        vel[1] - fp * vm * mt[1],
        { z: pos[2] - fp * am * mr[2], vz: vel[2] - fp * vm * mt[2] }
      );
      addBody(
        sim,
        'dust',
        mm,
        pos[0] + fm * am * mr[0],
        pos[1] + fm * am * mr[1],
        vel[0] + fm * vm * mt[0],
        vel[1] + fm * vm * mt[1],
        { z: pos[2] + fm * am * mr[2], vz: vel[2] + fm * vm * mt[2] }
      );
      carried = m + mm;
      moons++;
    } else {
      addBody(sim, 'planet', m, pos[0], pos[1], vel[0], vel[1], { z: pos[2], vz: vel[2] });
    }
    p = [p[0] + carried * v * tang[0], p[1] + carried * v * tang[1], p[2] + carried * v * tang[2]];
    planets++;
    a *= 2.5 + r() * 0.3;
  }
  star.vx -= p[0] / M;
  star.vy -= p[1] / M;
  star.vz -= p[2] / M;
  return { planets, moons };
}

/** A star with its satellites (see `addSatellites`), drifting at `vel`. */
export function seedSystem(
  sim: Sim,
  cx: number,
  cy: number,
  cz: number,
  vel: Vec3,
  M: number,
  aMax: number,
  maxPlanets: number,
  tilt: number
): Body {
  const star = addBody(sim, 'star', M, cx, cy, vel[0], vel[1], { z: cz, vz: vel[2], burned: 0 });
  addSatellites(sim, star, aMax, maxPlanets, tilt);
  return star;
}

/**
 * The random universe. It is everything you can see zoomed all the way out: 1 / zoomMin² times the area of a 1000 × 600
 * picture, and more again for a bigger pane, so it gets that many times the bodies and the default view keeps one
 * density. Every star and black hole carries its own ladder of planets and moons, because a body that merely drifts past
 * a star is nearly always faster than the star's escape speed there: orbits need the speed to match the mass and the
 * distance. A few systems drift on their own, and the rest are free drifters.
 */
export function seedDrift(sim: Sim): void {
  const r = sim.rand;
  const { width: W, height: H, focal, zoomMin } = sim.p;
  const A = (1 / (zoomMin * zoomMin)) * clamp((W * H) / (1000 * 600), 0.5, 3);
  const put = (kind: Body['kind'], m: number, extra: Partial<Body> = {}): Body => {
    const { x, y, z } = freeSpot(sim, 22 + Math.cbrt(m) * 2);
    const fast = r() < 0.12; // comets: these cross the whole depth in half a minute
    const speed = fast ? 25 + r() * 20 : 1.5 + r() * 8.5;
    // The same speed in every direction: as many bodies move toward or away from the viewer as sideways.
    const d = randomUnit(r);
    return addBody(sim, kind, m, x, y, d[0] * speed, d[1] * speed, {
      z,
      vz: d[2] * speed,
      ...extra
    });
  };
  // Small solar systems that drift slowly, well inside the universe, so some bodies really do keep orbiting.
  const aMax = 150;
  const centres: Vec3[] = [];
  for (let i = 0; i < Math.round(2 * A); i++) {
    const M = 90 + r() * 50;
    let c: Vec3 = [W / 2, H / 2, 300];
    for (let t = 0; t < 100; t++) {
      const z = 80 + r() * 520;
      const k = (focal + z) / focal / zoomMin;
      c = [W / 2 + (-0.38 + 0.76 * r()) * W * k, H / 2 + (-0.38 + 0.76 * r()) * H * k, z];
      if (centres.every(o => Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]) > 2 * aMax)) break;
    }
    centres.push(c);
    const dir = randomUnit(r);
    seedSystem(
      sim,
      c[0],
      c[1],
      c[2],
      [dir[0] * 1.5, dir[1] * 1.5, dir[2] * 1.5],
      M,
      aMax,
      3,
      (25 + r() * 25) * DEG
    );
  }
  for (let i = 0; i < Math.max(1, Math.round(A / 2)); i++) {
    addSatellites(sim, put('hole', 90 + r() * 60), 120, 3, (15 + r() * 40) * DEG);
  }
  for (let i = 0; i < Math.round(3 * A); i++) {
    addSatellites(
      sim,
      put('star', 70 + r() * 190, { burned: r() * 0.8 }),
      140,
      3,
      (15 + r() * 40) * DEG
    );
  }
  for (let i = 0; i < Math.round(10 * A); i++) put('planet', 4 + r() * 24);
  for (let i = 0; i < Math.round(15 * A); i++) put('dust', 0.6 + r() * 0.9);
  ensureMoving(sim, 0.8);
}

/**
 * The real solar system. Distances: a = 46 px · AU^0.55 (the real ratios squeezed so Neptune fits). Masses: the real
 * ratios to the Sun (Sun = 120). Sizes: drawn sizes, real order, squeezed. Speeds: circular, so the real period ratios
 * follow from gravity (Kepler's third law), not from a table. All eight orbit the same way in nearly one plane, which is
 * tilted toward the viewer so the planets swing in depth. The whole system drifts, so nothing is at rest.
 */
export const PLANETS = [
  { name: 'Mercury', au: 0.387, mass: 2.0e-5, r: 1.6, hue: 30, sat: 8, lit: 1.0, ring: false },
  { name: 'Venus', au: 0.723, mass: 2.9e-4, r: 2.3, hue: 45, sat: 45, lit: 1.1, ring: false },
  { name: 'Earth', au: 1.0, mass: 3.6e-4, r: 2.5, hue: 210, sat: 60, lit: 1.0, ring: false },
  { name: 'Mars', au: 1.524, mass: 3.8e-5, r: 1.9, hue: 12, sat: 60, lit: 0.9, ring: false },
  { name: 'Jupiter', au: 5.203, mass: 0.115, r: 7.2, hue: 32, sat: 45, lit: 1.1, ring: false },
  { name: 'Saturn', au: 9.537, mass: 0.034, r: 6.2, hue: 46, sat: 40, lit: 1.1, ring: true },
  { name: 'Uranus', au: 19.19, mass: 0.0052, r: 4.2, hue: 185, sat: 50, lit: 1.0, ring: false },
  { name: 'Neptune', au: 30.07, mass: 0.0062, r: 4.0, hue: 225, sat: 65, lit: 0.9, ring: false }
] as const;

export function seedSolar(sim: Sim): Body {
  const { width: W, height: H, G } = sim.p;
  const r = sim.rand;
  const M = 120;
  const vel: Vec3 = [0.3, 0.2, 0.3]; // the Sun's own motion, 0.5 px/s, sideways and away, where the room grows
  const sun = addBody(sim, 'star', M, W / 2, H / 2, vel[0], vel[1], {
    z: 220,
    vz: vel[2],
    burned: 0,
    name: 'Sun',
    tempK: 5800
  });
  const tilt = 22 * DEG;
  let pTot: Vec3 = [0, 0, 0];
  for (const pl of PLANETS) {
    const a = 46 * Math.pow(pl.au, 0.55);
    const t = tilt + (r() - 0.5) * 6 * DEG; // each orbit a few degrees off the common plane
    const e1: Vec3 = [1, 0, 0];
    const e2: Vec3 = [0, Math.cos(t), Math.sin(t)];
    const ph = r() * TWO_PI;
    const c = Math.cos(ph);
    const sn = Math.sin(ph);
    const soft = sim.p.soft * (sun.r + pl.r);
    const v = Math.sqrt((G * (M + pl.mass) * a * a) / Math.pow(a * a + soft * soft, 1.5));
    const pv: Vec3 = [
      -sn * v * e1[0] + c * v * e2[0],
      -sn * v * e1[1] + c * v * e2[1],
      -sn * v * e1[2] + c * v * e2[2]
    ];
    addBody(
      sim,
      'planet',
      pl.mass,
      W / 2 + a * (c * e1[0] + sn * e2[0]),
      H / 2 + a * (c * e1[1] + sn * e2[1]),
      vel[0] + pv[0],
      vel[1] + pv[1],
      {
        z: 220 + a * (c * e1[2] + sn * e2[2]),
        vz: vel[2] + pv[2],
        name: pl.name,
        named: true,
        fixedR: pl.r,
        fixedM: pl.mass,
        ring: pl.ring,
        hue: pl.hue,
        sat: pl.sat,
        lit: pl.lit
      }
    );
    pTot = [pTot[0] + pl.mass * pv[0], pTot[1] + pl.mass * pv[1], pTot[2] + pl.mass * pv[2]];
  }
  sun.vx = vel[0] - pTot[0] / M; // the planets' momentum is cancelled: the system's centre moves at `vel`
  sun.vy = vel[1] - pTot[1] / M;
  sun.vz = vel[2] - pTot[2] / M;
  ensureMoving(sim, 0.4);
  return sun;
}

/** The calm system, plus an intruding star coming in from a corner, from the far side: watch what gravity does. */
export function seedOrbits(sim: Sim): void {
  seedSolar(sim);
  // The intruder moves; the solar system was already made to move by seedSolar. Pushing the Sun again here would
  // kick it alone and unbind the outer planets (Neptune's circular speed is under 2 px/s).
  addBody(sim, 'star', 90, 120, 120, 14, 6, { z: 800, vz: -20, burned: 0.3, name: 'Intruder' });
}

/* ------------------------------------------------------------------ inflow */

/**
 * A whole little system drifts in: a star with its planets and moons, far enough away (1250–1450 px deep, where the edge
 * is wide: wide enough that the system is entirely between the edge and the limit where bodies are deleted, even at the
 * top and bottom) that all of it starts beyond the edge.
 */
function arriveSystem(sim: Sim): void {
  const p = sim.p;
  const r = sim.rand;
  const { width: W, height: H, focal } = p;
  const aMax = 100;
  const z = 1250 + r() * 200;
  const k = (focal + z) / focal / p.zoomMin;
  const hx = (W / 2) * k;
  const hy = (H / 2) * k;
  const horizontal = r() < H / (W + H);
  const sign = r() < 0.5 ? -1 : 1;
  // The satellites sit at slightly different depths, where the edge is a little wider (up to ~3%): leave room for that.
  const out = aMax + 10 + 0.035 * (horizontal ? hx : hy);
  const tilt = (10 + r() * 15) * DEG;
  let x: number;
  let y: number;
  if (horizontal) {
    x = W / 2 + sign * (hx + out);
    y = H / 2 + (-0.8 + 1.6 * r()) * hy;
  } else {
    y = H / 2 + sign * (hy + out);
    x = W / 2 + (-0.8 + 1.6 * r()) * hx;
  }
  const target: Vec3 = [W / 2 + (-0.5 + r()) * hx, H / 2 + (-0.5 + r()) * hy, z];
  const d = unit3(
    target[0] - x,
    target[1] - y,
    (r() - 0.5) * 0.4 * Math.hypot(target[0] - x, target[1] - y)
  );
  const speed = 1.5 + r() * 2.5;
  const star = seedSystem(
    sim,
    x,
    y,
    z,
    [d[0] * speed, d[1] * speed, d[2] * speed],
    90 + r() * 50,
    aMax,
    3,
    tilt
  );
  star.arrived = horizontal
    ? sign < 0
      ? 'the left'
      : 'the right'
    : sign < 0
      ? 'the top'
      : 'the bottom';
  sim.stats.arrived += 1;
  log(
    sim,
    `A star with planets #${star.id} (${star.m.toFixed(0)}) drifted in from ${star.arrived}`
  );
}

/**
 * Inflow: when the universe is thinner than `inflowTarget`, new bodies drift in. The chance of an arrival per second is
 * inflowRate · (target − count) / target, so it is busy when empty and stops when full. Four in five come in from just
 * beyond a screen edge (at a random depth, aimed at a point inside the picture); one in five comes up from far away and
 * grows as it approaches. One in eight is a whole little system. The mix is the seeded universe's: mostly dust and
 * planets, some stars, rarely a black hole (never a second one while one is there), and about one in eight is a fast
 * comet.
 */
export function arrive(sim: Sim, dt: number): void {
  const p = sim.p;
  const r = sim.rand;
  const count = sim.bodies.length;
  if (p.inflowTarget <= 0) return;
  const rate = p.inflowRate * Math.max(0, (p.inflowTarget - count) / p.inflowTarget);
  if (r() >= rate * dt || count >= p.maxBodies) return;
  const { width: W, height: H, focal, zMax } = p;
  if (r() < 0.12 && count + 12 < p.maxBodies) {
    arriveSystem(sim);
    return;
  }

  let kind: Body['kind'];
  let m: number;
  const roll = r();
  const hasHole = sim.bodies.some(b => b.kind === 'hole');
  if (roll < 0.48) {
    kind = 'dust';
    m = 0.6 + r() * 0.8;
  } else if (roll < 0.86) {
    kind = 'planet';
    m = 4 + r() * 24;
  } else if (roll < 0.97 || hasHole) {
    kind = 'star';
    m = 70 + r() * 190;
  } else {
    kind = 'hole';
    m = 90 + r() * 60;
  }
  const fast = r() < 0.12;
  const speed = fast ? 25 + r() * 20 : 1.5 + r() * 8.5;
  const b = makeBody(sim, kind, m, 0, 0, 0, 0, kind === 'star' ? { burned: r() * 0.5 } : {});

  let from: string | undefined;
  let x = 0;
  let y = 0;
  let z = 0;
  let dir: Vec3 = [0, 0, 0];
  for (let attempt = 0; attempt < 12; attempt++) {
    if (r() < 0.2) {
      // up from far away: a speck that grows as it comes
      from = 'far away';
      z = Math.min(zMax - 250, 1150 + r() * 250);
      const k = (focal + z) / focal / p.zoomMin;
      x = W / 2 + (-0.4 + 0.8 * r()) * W * k;
      y = H / 2 + (-0.4 + 0.8 * r()) * H * k;
      dir = unit3((r() - 0.5) * 0.4, (r() - 0.5) * 0.4, -1);
    } else {
      // in from just beyond a screen edge, at a random depth
      z = clamp(250 + gauss(r) * 300, -300, 1100);
      const k = (focal + z) / focal / p.zoomMin;
      const hx = (W / 2) * k;
      const hy = (H / 2) * k;
      const horizontal = r() < H / (W + H); // a left/right edge is as tall as the screen
      const sign = r() < 0.5 ? -1 : 1;
      const out = 1.07; // just outside the picture, and inside the limit where a body is removed
      if (horizontal) {
        from = sign < 0 ? 'the left' : 'the right';
        x = W / 2 + sign * (hx * out + 24 + b.r);
        y = H / 2 + (-0.9 + 1.8 * r()) * hy;
      } else {
        from = sign < 0 ? 'the top' : 'the bottom';
        y = H / 2 + sign * (hy * out + 24 + b.r);
        x = W / 2 + (-0.9 + 1.8 * r()) * hx;
      }
      // aimed at a point well inside the picture at the same depth, with a little drift in depth
      const tx = W / 2 + (-0.5 + r()) * hx;
      const ty = H / 2 + (-0.5 + r()) * hy;
      const d = unit3(tx - x, ty - y, 0);
      dir = unit3(d[0], d[1], (r() - 0.5) * 0.8);
    }
    if (sim.bodies.every(o => Math.hypot(o.x - x, o.y - y, o.z - z) > o.r + b.r + 12)) break;
    from = undefined;
  }
  if (!from) return; // no free spot this time
  place(b, x, y, z);
  b.vx = dir[0] * speed;
  b.vy = dir[1] * speed;
  b.vz = dir[2] * speed;
  b.arrived = from;
  sim.bodies.push(b);
  sim.stats.arrived++;
  if (kind === 'star' || kind === 'hole') {
    log(
      sim,
      `${kind === 'hole' ? 'A black hole' : 'A star'} #${b.id} (${b.m.toFixed(0)}) drifted in from ${from}`
    );
  }
}
