import { describe, expect, it, vi } from 'vitest';
import {
  addBody,
  aimAt,
  bindingOf,
  createSim,
  describe as describeBody,
  fmtMass,
  nearestBody,
  orbitAround,
  removeBody,
  reverse,
  setKind,
  setMass,
  setSpeed,
  totals,
  trailPoints
} from './bodies';
import { boundaryFade, project, unproject, zoomAt } from './camera';
import { step } from './engine';
import { predictPath } from './predict';
import { addSatellites, ensureMoving, PLANETS, seedDrift, seedOrbits, seedSolar } from './seeds';
import type { Body, Params, Sim } from './types';

// These run real physics for simulated minutes; each takes a few seconds, more on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

/** An open universe: big, and nothing leaves it, so a test can watch what it likes for as long as it likes. */
const open = (extra: Partial<Params> = {}): Sim =>
  createSim({ bounds: false, width: 2000, height: 2000, ...extra });

const run = (sim: Sim, seconds: number): void => {
  const n = Math.round(seconds / sim.p.dt);
  for (let i = 0; i < n; i++) step(sim);
};

/** Step until `cond` is true (or a minute passes). */
const until = (sim: Sim, cond: (s: Sim) => boolean): void => {
  for (let i = 0; i < 60 / sim.p.dt && !cond(sim); i++) step(sim);
};

const speedOf = (b: Body): number => Math.hypot(b.vx, b.vy, b.vz);
const star = (sim: Sim, m: number, x = 1000, y = 1000, z = 300, extra: Partial<Body> = {}): Body =>
  addBody(sim, 'star', m, x, y, 0, 0, { z, burned: 0, ...extra });

describe('gravity and orbits', () => {
  it('keeps a circular orbit: energy within 0.5% over five periods, radius within 2%', () => {
    const sim = open();
    const sun = star(sim, 300);
    sun.burned = -1000; // freeze its fuel so it does not die during the run
    const r = 100;
    const v = Math.sqrt((sim.p.G * 300) / r);
    const grain = addBody(sim, 'dust', 1, 1000 + r, 1000, 0, v, { z: 300 });
    sun.vy = (-grain.m * v) / sun.m; // zero total momentum
    const e0 = totals(sim).energy;
    const period = (2 * Math.PI * r) / v;
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i < (5 * period) / sim.p.dt; i++) {
      step(sim);
      if (i % 12 === 0) {
        const d = Math.hypot(grain.x - sun.x, grain.y - sun.y, grain.z - sun.z);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
    }
    expect(Math.abs((totals(sim).energy - e0) / e0)).toBeLessThan(0.005);
    expect(lo).toBeGreaterThan(98);
    expect(hi).toBeLessThan(102);
  });

  it('holds at the 60 Hz the Home screen runs at: a planet keeps its orbit for 10 minutes', () => {
    const sim = open({ dt: 1 / 60 });
    const sun = star(sim, 120);
    const p = addBody(sim, 'planet', 3, 1090, 1000, 0, 0, { z: 300 });
    orbitAround(sim, p, sun);
    const e0 = totals(sim).energy;
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i < 600 / sim.p.dt; i++) {
      step(sim);
      if (i % 6 === 0) {
        const d = Math.hypot(p.x - sun.x, p.y - sun.y, p.z - sun.z);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
    }
    expect(hi / lo).toBeLessThan(1.03);
    expect(Math.abs((totals(sim).energy - e0) / e0)).toBeLessThan(0.005);
  });
});

describe('collisions', () => {
  it('merges two bodies that touch gently, conserving mass and momentum, losing kinetic energy', () => {
    const sim = open();
    addBody(sim, 'planet', 10, 1000, 1000, 1, 0, { z: 300 });
    addBody(sim, 'planet', 10, 1040, 1000, -1, 0.5, { z: 300 });
    const t0 = totals(sim);
    run(sim, 40);
    const t1 = totals(sim);
    expect(sim.bodies).toHaveLength(1);
    expect(t1.mass).toBeCloseTo(t0.mass, 9);
    expect(t1.px).toBeCloseTo(t0.px, 6);
    expect(t1.py).toBeCloseTo(t0.py, 6);
    expect(t1.ke).toBeLessThan(t0.ke);
  });

  it('shatters the smaller body of a fast head-on hit, conserving mass and momentum', () => {
    const sim = open();
    addBody(sim, 'planet', 10, 900, 1000, 60, 0, { z: 300 });
    addBody(sim, 'planet', 10, 1100, 1000, -60, 0, { z: 300 });
    const t0 = totals(sim);
    run(sim, 6);
    const t1 = totals(sim);
    expect(sim.stats.shatters).toBeGreaterThanOrEqual(1);
    expect(sim.bodies.length).toBeGreaterThan(1);
    expect(t1.mass).toBeCloseTo(t0.mass, 9);
    expect(t1.px).toBeCloseTo(t0.px, 6);
  });

  it('sets a shatter’s fragments around the big body’s grown surface, so it does not swallow them next step', () => {
    const sim = open();
    const big = addBody(sim, 'planet', 40, 1000, 1000, 0, 0, { z: 300 });
    addBody(sim, 'planet', 10, 900, 1000, 70, 0, { z: 300 });
    until(sim, s => s.stats.shatters > 0);
    expect(sim.stats.shatters).toBe(1);
    const frags = sim.bodies.filter(b => b !== big && b.group === big.group);
    expect(frags.length).toBeGreaterThan(1);
    for (const f of frags) {
      expect(Math.hypot(f.x - big.x, f.y - big.y, f.z - big.z)).toBeGreaterThan(big.r + f.r);
    }
    run(sim, 0.3);
    expect(sim.bodies.filter(b => b !== big && b.group === big.group)).toHaveLength(frags.length);
  });

  it('bounces a pair just above escape speed (no merge, no shatter), warming both, momentum conserved', () => {
    const sim = open();
    const d0 = 2 * Math.cbrt(10) * sim.p.rockK;
    const vesc = Math.sqrt((2 * sim.p.G * 20) / d0);
    const v = 0.6 * vesc; // each: 1.2 × escape relative
    addBody(sim, 'planet', 10, 970, 1000, v, 0, { z: 300 });
    addBody(sim, 'planet', 10, 1030, 1000, -v, 0, { z: 300 });
    const t0 = totals(sim);
    until(sim, s => s.stats.bounces + s.stats.shatters + s.stats.merges > 0);
    const t1 = totals(sim);
    expect(sim.stats).toMatchObject({ bounces: 1, merges: 0, shatters: 0 });
    expect(sim.bodies.every(b => b.heat > 0)).toBe(true);
    expect(t1.px).toBeCloseTo(t0.px, 6);
    expect(t1.ke).toBeLessThan(t0.ke);
  });

  it('throws debris from a big merge, conserving mass and momentum, and the kinetic energy goes down', () => {
    const sim = open();
    const M = 60;
    const d0 = 2 * Math.cbrt(30) * sim.p.rockK;
    const vesc = Math.sqrt((2 * sim.p.G * M) / d0);
    // Gravity speeds a pair up as it falls in, so start close and slow: about 0.9 × escape at contact.
    const v = 0.375 * vesc;
    addBody(sim, 'planet', 30, 994, 1000, v, 3, { z: 300 });
    addBody(sim, 'planet', 30, 1006, 1000, -v, -1, { z: 300 });
    const t0 = totals(sim);
    until(sim, s => s.stats.merges > 0);
    const t1 = totals(sim);
    expect(sim.bodies.length).toBeGreaterThan(2);
    expect(t1.mass).toBeCloseTo(t0.mass, 9);
    expect(t1.px).toBeCloseTo(t0.px, 6);
    expect(t1.ke).toBeLessThan(t0.ke);
  });

  it('conserves mass and momentum on all three axes in an oblique hit', () => {
    const sim = open();
    addBody(sim, 'planet', 12, 980, 1000, 3, 0.5, { z: 310, vz: 1.5 });
    addBody(sim, 'planet', 9, 1015, 1006, -2, -1, { z: 296, vz: -0.5 });
    const t0 = totals(sim);
    until(sim, s => s.stats.merges + s.stats.bounces + s.stats.shatters > 0);
    const t1 = totals(sim);
    expect(t1.mass).toBeCloseTo(t0.mass, 9);
    expect(t1.px).toBeCloseTo(t0.px, 6);
    expect(t1.py).toBeCloseTo(t0.py, 6);
    expect(t1.pz).toBeCloseTo(t0.pz, 6);
  });

  it('has a black hole swallow what reaches it, keeping momentum', () => {
    const sim = open();
    const hole = addBody(sim, 'hole', 500, 1000, 1000, 0, 0, { z: 300 });
    addBody(sim, 'planet', 20, 1040, 1000, 0, 0, { z: 300 });
    const t0 = totals(sim);
    run(sim, 30);
    const t1 = totals(sim);
    expect(sim.bodies).toHaveLength(1);
    expect(hole.m).toBeGreaterThan(519);
    expect(t1.px).toBeCloseTo(t0.px, 6);
  });
});

describe('stars', () => {
  it('ignites two planets that merge past 60', () => {
    const sim = open();
    addBody(sim, 'planet', 40, 900, 1000, 2, 0, { z: 300 });
    addBody(sim, 'planet', 40, 940, 1000, -2, 0, { z: 300 });
    run(sim, 30);
    expect(sim.bodies.some(b => b.kind === 'star')).toBe(true);
    expect(sim.stats.ignitions).toBeGreaterThanOrEqual(1);
  });

  it('turns a 160-mass star that ran out of fuel into a dark dwarf of half the mass', () => {
    const sim = open();
    const s = star(sim, 160, 1000, 1000, 300, { burned: 0.9999 });
    run(sim, 3);
    expect(s.kind).toBe('dwarf');
    expect(s.m).toBeCloseTo(80, 9);
  });

  it('never burns out a star at or under 130', () => {
    const sim = open();
    const s = star(sim, 100, 1000, 1000, 300, { burned: 0.5 });
    run(sim, 120);
    expect(s.kind).toBe('star');
    expect(s.burned).toBe(0.5);
  });

  it('leaves a black hole when a 320 star goes supernova, conserving mass and momentum', () => {
    const sim = open();
    addBody(sim, 'star', 320, 1000, 1000, 3, 1, { z: 300, burned: 0.9999 });
    const t0 = totals(sim);
    run(sim, 0.5);
    const t1 = totals(sim);
    expect(sim.bodies.some(b => b.kind === 'hole')).toBe(true);
    expect(sim.stats.supernovae).toBe(1);
    expect(t1.mass).toBeCloseTo(t0.mass, 6);
    expect(t1.px).toBeCloseTo(t0.px, 6);
    expect(t1.py).toBeCloseTo(t0.py, 6);
  });

  it('bursts a 700 star at once with nothing left, its debris flying in depth too', () => {
    const sim = open();
    star(sim, 700);
    const t0 = totals(sim);
    run(sim, 2);
    const t1 = totals(sim);
    const zs = sim.bodies.map(b => b.z);
    expect(sim.bodies.some(b => b.kind === 'hole')).toBe(false);
    expect(sim.bodies.length).toBeGreaterThanOrEqual(5);
    expect(t1.mass).toBeCloseTo(t0.mass, 6);
    expect(Math.max(...zs)).toBeGreaterThan(310);
    expect(Math.min(...zs)).toBeLessThan(290);
    expect(Math.abs(t1.px)).toBeLessThan(1e-6);
    expect(Math.abs(t1.pz)).toBeLessThan(1e-6);
  });

  it('blows apart a planet given more heat than its gravity can hold', () => {
    const sim = open();
    const p = addBody(sim, 'planet', 20, 1000, 1000, 0, 0, { z: 300 });
    p.heat = bindingOf(sim, p) * 1.1;
    const t0 = totals(sim);
    run(sim, 0.2);
    expect(sim.stats.disruptions).toBe(1);
    expect(sim.bodies.length).toBeGreaterThan(3);
    expect(totals(sim).mass).toBeCloseTo(t0.mass, 9);
  });
});

describe('the camera', () => {
  it('draws far bodies smaller and near ones bigger, with no limit', () => {
    const sim = createSim();
    const at = (z: number) => project(sim, { x: 500, y: 300, z }).s;
    expect(at(1000)).toBeLessThan(at(0));
    expect(at(0)).toBeLessThan(at(-300));
    expect(project(sim, { x: 500, y: 300, z: -479 }).s).toBeGreaterThan(100);
    expect(project(sim, { x: 500, y: 300, z: -500 }).front).toBe(false);
  });

  it('unprojects what it projected, turned, tilted, zoomed and panned (100 points)', () => {
    const sim = createSim();
    Object.assign(sim.view, { yaw: 0.7, pitch: -0.4, zoom: 1.8, panX: 90, panY: -40 });
    let worst = 0;
    for (let i = 0; i < 100; i++) {
      const p = { x: (i * 97) % 1000, y: (i * 53) % 600, z: -300 + ((i * 131) % 1500) };
      const q = project(sim, p);
      const w = unproject(sim, q.x, q.y, q.depth);
      worst = Math.max(worst, Math.abs(w.x - p.x), Math.abs(w.y - p.y), Math.abs(w.z - p.z));
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('turns depth into sideways movement when yawed and into up-and-down when pitched', () => {
    const sim = createSim();
    sim.view.yaw = 0.2;
    const near = project(sim, { x: 500, y: 300, z: -100 }).x;
    const far = project(sim, { x: 500, y: 300, z: 600 }).x;
    expect(Math.abs(near - far)).toBeGreaterThan(60);
    sim.view.yaw = 0;
    sim.view.pitch = 0.5;
    const up = project(sim, { x: 500, y: 300, z: -100 }).y;
    const down = project(sim, { x: 500, y: 300, z: 600 }).y;
    expect(Math.abs(up - down)).toBeGreaterThan(60);
  });

  it('zooms toward the pointer: the point under it stays put, in and out, at any depth and angle', () => {
    const sim = createSim();
    let worst = 0;
    for (const [yaw, pitch] of [
      [0, 0],
      [0.6, -0.3],
      [-1.1, 0.5]
    ] as const) {
      for (const depth of [-200, 100, 700, 1400]) {
        for (const [mx, my] of [
          [800, 150],
          [120, 540],
          [500, 300]
        ] as const) {
          Object.assign(sim.view, { yaw, pitch, zoom: 1, panX: 0, panY: 0 });
          zoomAt(sim, 1.4, 300, 200); // an earlier zoom, so the pan is not zero
          const p = unproject(sim, mx, my, depth);
          zoomAt(sim, 1.7, mx, my);
          const q = project(sim, p);
          worst = Math.max(
            worst,
            Math.abs(q.x - mx),
            Math.abs(q.y - my),
            Math.abs(q.depth - depth)
          );
          zoomAt(sim, 1 / 3, mx, my);
          const q2 = project(sim, p);
          worst = Math.max(worst, Math.abs(q2.x - mx), Math.abs(q2.y - my));
        }
      }
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('clamps the zoom, and the screen edge at the farthest zoom-out is exactly the edge of the universe', () => {
    const sim = createSim();
    for (let i = 0; i < 30; i++) zoomAt(sim, 2, 700, 100);
    expect(sim.view.zoom).toBe(sim.p.zoomMax);
    for (let i = 0; i < 30; i++) zoomAt(sim, 0.5, 700, 100);
    expect(sim.view.zoom).toBe(sim.p.zoomMin);
    expect(sim.view.panX).toBeCloseTo(0, 9);
    expect(sim.view.panY).toBeCloseTo(0, 9);
    let err = 0;
    for (const z of [-300, 0, 400, 1000, 1500]) {
      const half = (500 * ((sim.p.focal + z) / sim.p.focal)) / sim.p.zoomMin;
      err = Math.max(
        err,
        Math.abs(project(sim, { x: 500 + half, y: 300, z }).x - 1000),
        Math.abs(project(sim, { x: 500, y: 300 + (half * 300) / 500, z }).y - 600)
      );
    }
    expect(err).toBeLessThan(1e-6);
  });

  it('never lets 400 random zooms look beyond the edge of the universe', () => {
    const sim = createSim();
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    let beyond = 0;
    for (let i = 0; i < 400; i++) {
      zoomAt(sim, Math.exp((rnd() - 0.5) * 1.2), rnd() * 1000, rnd() * 600);
      for (const z of [-300, 300, 1200]) {
        for (const [sx, sy] of [
          [0, 0],
          [1000, 600],
          [0, 600],
          [1000, 0]
        ] as const) {
          const w = unproject(sim, sx, sy, z);
          const half = (500 * ((sim.p.focal + z) / sim.p.focal)) / sim.p.zoomMin;
          if (Math.abs(w.x - 500) > half + 1e-6 || Math.abs(w.y - 300) > (half * 300) / 500 + 1e-6)
            beyond++;
        }
      }
    }
    expect(beyond).toBe(0);
  });

  it('picks the nearer of two bodies on one line of sight, and nothing that is hidden', () => {
    const sim = createSim();
    addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: 100 });
    const near = addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: -100 });
    const q = project(sim, near);
    expect(nearestBody(sim, q.x, q.y, 4)).toBe(near);
    expect(nearestBody(sim, q.x, q.y, 4, () => false)).toBeNull();
  });

  it('picks a small planet in front of a big star when the pointer is inside both', () => {
    const sim = createSim();
    addBody(sim, 'star', 300, 500, 300, 0, 0, { z: 100, burned: 0 });
    const planet = addBody(sim, 'planet', 5, 500, 300, 0, 0, { z: -100 });
    const q = project(sim, planet);
    expect(nearestBody(sim, q.x, q.y, 4)).toBe(planet);
  });

  it('fades a body only near the edge, and not at the screen edge of the farthest zoom-out', () => {
    const sim = createSim();
    const mid = addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: 200 });
    expect(boundaryFade(sim, mid)).toBe(1);
    const half = (500 * ((480 + 200) / 480)) / sim.p.zoomMin;
    mid.x = 500 + half;
    expect(boundaryFade(sim, mid)).toBeCloseTo(1, 9);
    mid.x = 500 + half * 1.12 + 40 + mid.r - 1;
    expect(boundaryFade(sim, mid)).toBeLessThan(0.05);
    const far = addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: sim.p.zMax - 30 });
    expect(boundaryFade(sim, far)).toBeLessThan(0.25);
  });
});

describe('size follows distance, and the edge removes', () => {
  it('shrinks a receding star, swells an approaching one until it passes the camera, then stops drawing it', () => {
    const away = open();
    const pa = addBody(away, 'star', 100, 1000, 1000, 0, 0, { z: 0, vz: 60, burned: 0 });
    const toward = open();
    const pt = addBody(toward, 'star', 100, 1000, 1000, 0, 0, { z: 600, vz: -60, burned: 0 });
    const px = (sim: Sim, b: Body): number => {
      const q = project(sim, b);
      return q.front ? b.r * q.s : 0;
    };
    let shrinking = true;
    let prev = px(away, pa);
    for (let i = 0; i < 22 / away.p.dt; i++) {
      step(away);
      const a = px(away, pa);
      if (a > prev + 1e-9) shrinking = false;
      prev = a;
    }
    let growing = true;
    let prevT = px(toward, pt);
    let max = 0;
    let passed = false;
    for (let i = 0; i < 40 / toward.p.dt && !passed; i++) {
      step(toward);
      const t = px(toward, pt);
      if (t === 0) passed = true;
      else if (t < prevT - 1e-9) growing = false;
      prevT = t;
      max = Math.max(max, t);
    }
    expect(shrinking).toBe(true);
    expect(growing).toBe(true);
    expect(max).toBeGreaterThan(3 * pt.r);
    expect(passed).toBe(true);
    const sim = open();
    const dust = addBody(sim, 'dust', 1, 1000, 1000, 0, 0, { z: sim.p.zMax });
    expect(dust.r * project(sim, dust).s).toBeLessThan(0.5);
  });

  it('removes a body that leaves, never turning it round, and keeps the ones that stay', () => {
    const sim = createSim({ seed: 5 });
    sim.view.zoom = sim.p.zoomMin; // from the farthest zoom-out the screen edge is the universe's edge
    const right = addBody(sim, 'planet', 10, 900, 300, 80, 12, { z: 300 });
    const corner = addBody(sim, 'dust', 1, 100, 100, -60, -40, { z: 300 });
    const far = addBody(sim, 'planet', 10, 600, 300, 60, 0, { z: 1000 });
    const calm = addBody(sim, 'planet', 10, 500, 300, 0.5, 0, { z: 100 });
    let farMax = 0;
    let reversed = 0;
    for (let i = 0; i < 75 / sim.p.dt; i++) {
      step(sim);
      for (const b of [right, corner, far])
        if (!b.dead && b.vx * (b === corner ? -1 : 1) < -5) reversed++;
      if (!far.dead) farMax = Math.max(farMax, Math.abs(project(sim, far).x - 500));
    }
    expect([right.dead, corner.dead, far.dead]).toEqual([true, true, true]);
    expect(reversed).toBe(0);
    expect(farMax).toBeGreaterThan(480);
    expect(farMax).toBeLessThan(640);
    expect(calm.dead).toBe(false);
    expect(sim.stats.gone).toBe(3);
  });

  it('removes a body that flies past the camera and one beyond the far limit', () => {
    const sim = createSim({ seed: 4 });
    const toward = addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: 300, vz: -60 });
    const away = addBody(sim, 'planet', 10, 500, 300, 0, 0, { z: 1500, vz: 40 });
    run(sim, 20);
    expect(toward.dead && away.dead).toBe(true);
  });

  it('does not delete anything because the camera is turned and zoomed', () => {
    const sim = createSim({ seed: 8 });
    const a = addBody(sim, 'planet', 10, 900, 300, 0, 0, { z: 100 });
    const b = addBody(sim, 'planet', 10, 120, 80, 0, 0, { z: 700 });
    Object.assign(sim.view, { yaw: 1.2, pitch: 0.6, zoom: 4 });
    run(sim, 20);
    expect(a.dead || b.dead).toBe(false);
    expect(sim.stats.gone).toBe(0);
  });
});

describe('where a body has been and where it is going', () => {
  it('records a point every 0.25 s, 1 px apart for a steady 4 px/s, keeping the last 100 s', () => {
    const sim = open();
    const b = addBody(sim, 'dust', 1, 1000, 1000, 4, 0, { z: 300 });
    run(sim, 20);
    const p = trailPoints(b);
    const gaps = p
      .slice(1, -1)
      .map((q, i) => Math.hypot(q.x - p[i]!.x, q.y - p[i]!.y, q.z - p[i]!.z));
    expect(p.length).toBeGreaterThanOrEqual(81);
    expect(gaps.every(g => Math.abs(g - 1) < 0.01)).toBe(true);
    expect(p[p.length - 1]).toMatchObject({ x: b.x, z: b.z });
    run(sim, 100);
    expect(trailPoints(b)).toHaveLength(401);
  });

  it('predicts the real solar system exactly (under 1.5 px over 40 s for four planets)', () => {
    for (const name of ['Mercury', 'Earth', 'Jupiter', 'Neptune']) {
      const sim = createSim({ seed: 31 });
      seedSolar(sim);
      const b = sim.bodies.find(x => x.name === name)!;
      const pr = predictPath(sim, b, 40);
      let worst = 0;
      for (let i = 1; i <= 80; i++) {
        run(sim, 0.5);
        const q = pr.points[i]!;
        worst = Math.max(worst, Math.hypot(q.x - b.x, q.y - b.y, q.z - b.z));
      }
      expect(pr.end).toBe('horizon');
      expect(pr.points).toHaveLength(81);
      expect(worst).toBeLessThan(1.5);
    }
  });

  it('predicts a collision with the right body at the right time, and an exit at the right time', () => {
    const c = open();
    const a = addBody(c, 'planet', 10, 900, 1000, 5, 0, { z: 300 });
    const b = addBody(c, 'planet', 10, 1100, 1000, -5, 0, { z: 300 });
    const pc = predictPath(c, a, 40);
    until(c, s => s.stats.merges + s.stats.bounces + s.stats.shatters > 0);
    expect(pc.end).toBe('collision');
    expect(pc.other).toBe(b);
    expect(Math.abs(pc.t - c.time)).toBeLessThan(1.5);

    const l = createSim({ seed: 5 });
    const runner = addBody(l, 'planet', 10, 900, 300, 60, 0, { z: 100 });
    const pl = predictPath(l, runner, 40);
    until(l, () => runner.dead);
    expect(pl.end).toBe('leaves');
    expect(Math.abs(pl.t - l.time)).toBeLessThan(1);
  });

  it('keeps going for the whole horizon when nothing is in the way', () => {
    const q = open();
    const d = addBody(q, 'planet', 10, 1000, 1000, 2, 1, { z: 300 });
    const pq = predictPath(q, d, 40);
    expect(pq.end).toBe('horizon');
    expect(pq.points).toHaveLength(81);
  });
});

describe('editing a body', () => {
  it('sets the speed and keeps the direction; nothing may stand still', () => {
    const sim = open();
    const b = addBody(sim, 'planet', 10, 1000, 1000, 3, 4, { z: 300 });
    setSpeed(sim, b, 10);
    expect(speedOf(b)).toBeCloseTo(10, 9);
    expect(b.vx / b.vy).toBeCloseTo(3 / 4, 9);
    setSpeed(sim, b, 0);
    expect(speedOf(b)).toBeCloseTo(0.3, 9);
  });

  it('aims at another body in 3D keeping the speed, and the predicted path then ends there', () => {
    const sim = open();
    const b = addBody(sim, 'planet', 10, 1000, 1000, 3, 4, { z: 300 });
    const target = addBody(sim, 'planet', 10, 1500, 1000, 0, 0, { z: 700 });
    setSpeed(sim, b, 20);
    aimAt(b, target);
    const len = Math.hypot(500, 0, 400);
    expect(b.vx / 20).toBeCloseTo(500 / len, 9);
    expect(b.vz / 20).toBeCloseTo(400 / len, 9);
    const pa = predictPath(sim, b, 60);
    expect(pa.end).toBe('collision');
    expect(pa.other).toBe(target);
    reverse(b);
    expect(b.vx).toBeLessThan(0);
    expect(speedOf(b)).toBeCloseTo(20, 9);
  });

  it('turns a planet past 60 into a star, and a type change gives a black hole its horizon', () => {
    const sim = open();
    const b = addBody(sim, 'planet', 10, 1000, 1000, 3, 4, { z: 300 });
    setMass(sim, b, 70);
    expect(b.kind).toBe('star');
    setKind(sim, b, 'hole');
    expect(b.m).toBe(200);
    expect(b.r).toBeCloseTo((2 * sim.p.G * 200) / sim.p.c2, 9);
    removeBody(sim, b);
    step(sim);
    expect(sim.bodies).not.toContain(b);
  });

  it('keeps a real planet its name and kind when its mass is edited, with its size following the cube root', () => {
    const sim = createSim({ seed: 2 });
    seedSolar(sim);
    const earth = sim.bodies.find(b => b.name === 'Earth')!;
    const r0 = earth.r;
    setMass(sim, earth, earth.m * 1000);
    expect(earth).toMatchObject({ name: 'Earth', kind: 'planet' });
    expect(earth.r / r0).toBeCloseTo(10, 9);
    setMass(sim, earth, 3.6e-4);
    expect(earth.r).toBeCloseTo(r0, 9);
    expect(fmtMass(earth.m)).toBe('3.6e-4');
    expect(describeBody(sim, earth)[0]).toContain('Earth');
  });

  it('puts a body in circular orbit: stable for 10 periods, faster round a heavier centre (v² = G(M+m)/d)', () => {
    const sim = open();
    const heavy = addBody(sim, 'star', 100, 1000, 1000, 1.5, -0.5, { z: 300, burned: 0 });
    const light = addBody(sim, 'planet', 5, 1090, 1000, 9, 0, { z: 300 }); // heading away: nowhere near an orbit
    orbitAround(sim, light, heavy);
    const period =
      (2 * Math.PI * 90) /
      Math.hypot(light.vx - heavy.vx, light.vy - heavy.vy, light.vz - heavy.vz);
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i < (10 * period) / sim.p.dt; i++) {
      step(sim);
      if (i % 12 === 0) {
        const d = Math.hypot(light.x - heavy.x, light.y - heavy.y, light.z - heavy.z);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
    }
    expect(hi / lo).toBeLessThan(1.06);
    expect(lo).toBeGreaterThan(80);

    const speedFor = (M: number): number => {
      const s = open();
      const c = addBody(s, 'star', M, 1000, 1000, 0, 0, { z: 300, burned: 0 });
      const b = addBody(s, 'planet', 3, 1090, 1000, 0, 0, { z: 300 });
      orbitAround(s, b, c);
      return speedOf(b);
    };
    expect(speedFor(120) / speedFor(30)).toBeCloseTo(Math.sqrt(123 / 33), 2);
  });
});

describe('seeds', () => {
  it('gives every body in every scene some speed', () => {
    for (const [make, seed] of [
      [seedDrift, 1],
      [seedDrift, 2],
      [seedSolar, 3],
      [seedOrbits, 4]
    ] as const) {
      const sim = createSim({ seed });
      make(sim);
      expect(Math.min(...sim.bodies.map(speedOf))).toBeGreaterThanOrEqual(0.3);
    }
  });

  it('puts a good share of rocks in orbit round something much heavier (it was 10–13% before the satellites)', () => {
    const G = 8;
    const share = (seed: number): number => {
      const sim = createSim({ seed });
      seedDrift(sim);
      const rocks = sim.bodies.filter(b => b.kind === 'planet' || b.kind === 'dust');
      let bound = 0;
      for (const b of rocks) {
        let best: Body | null = null;
        let bw = 0;
        for (const o of sim.bodies) {
          if (o === b || o.m <= 3 * b.m) continue;
          const d2 = (o.x - b.x) ** 2 + (o.y - b.y) ** 2 + (o.z - b.z) ** 2;
          if (o.m / (d2 + 100) > bw) {
            bw = o.m / (d2 + 100);
            best = o;
          }
        }
        if (!best) continue;
        const d = Math.sqrt((best.x - b.x) ** 2 + (best.y - b.y) ** 2 + (best.z - b.z) ** 2);
        const v2 = (b.vx - best.vx) ** 2 + (b.vy - best.vy) ** 2 + (b.vz - best.vz) ** 2;
        if (0.5 * v2 - (G * (best.m + b.m)) / d < 0 && d < 400) bound++;
      }
      return bound / rocks.length;
    };
    for (const seed of [1, 2, 3]) expect(share(seed)).toBeGreaterThanOrEqual(0.35);
  });

  it('seeds the real solar system: eight named planets in order, real mass ratios, Kepler periods', () => {
    const sim = createSim({ seed: 11 });
    const sun = seedSolar(sim);
    const planets = sim.bodies.filter(b => b.named);
    expect(sun.name).toBe('Sun');
    expect(planets.map(p => p.name)).toEqual(PLANETS.map(p => p.name));
    const jupiter = planets.find(p => p.name === 'Jupiter')!;
    const earth = planets.find(p => p.name === 'Earth')!;
    expect(jupiter.m / earth.m).toBeGreaterThan(313);
    expect(jupiter.m / earth.m).toBeLessThan(323);
    expect(sun.m / jupiter.m).toBeGreaterThan(1000);
    expect(sun.m / jupiter.m).toBeLessThan(1090);
    // Turns made in 300 s × a^1.5 is the same for every planet (Kepler's third law).
    const a0 = planets.map(p => Math.hypot(p.x - sun.x, p.y - sun.y, p.z - sun.z));
    const turns = planets.map(() => ({ ang: 0, last: null as number | null }));
    for (let i = 0; i < 300 / sim.p.dt; i++) {
      step(sim);
      if (i % 12 === 0) {
        planets.forEach((p, k) => {
          const ang = Math.atan2(p.y - sun.y, p.x - sun.x);
          const t = turns[k]!;
          if (t.last !== null) {
            let da = ang - t.last;
            while (da > Math.PI) da -= 2 * Math.PI;
            while (da < -Math.PI) da += 2 * Math.PI;
            t.ang += da;
          }
          t.last = ang;
        });
      }
    }
    const kep = planets.map(
      (_p, k) => (Math.abs(turns[k]!.ang) / (2 * Math.PI)) * Math.pow(a0[k]!, 1.5)
    );
    expect((Math.max(...kep) - Math.min(...kep)) / kep[2]!).toBeLessThan(0.12);
    const made = planets.map((_p, k) => Math.abs(turns[k]!.ang));
    for (let k = 1; k < made.length; k++) expect(made[k - 1]!).toBeGreaterThan(made[k]!);
    expect(sim.stats).toMatchObject({ gone: 0, merges: 0, bounces: 0, shatters: 0 });
  });

  it('gives a star its planets and moons, and they stay for 5 minutes with no collision', () => {
    const sim = open();
    const sun = star(sim, 120);
    sun.vx = 1;
    const made = addSatellites(sim, sun, 300, 4, 0.6);
    const sats = sim.bodies.filter(b => b !== sun);
    run(sim, 300);
    expect(made.planets).toBeGreaterThanOrEqual(3);
    expect(made.moons).toBeGreaterThanOrEqual(1);
    expect(sats.every(b => sim.bodies.includes(b))).toBe(true);
    expect(sim.stats.merges + sim.stats.bounces + sim.stats.shatters).toBe(0);
    expect(ensureMoving).toBeTypeOf('function');
  });
});

describe('inflow', () => {
  it('brings bodies in from off screen, heading inward, never removed on arrival, from every edge and from far away', () => {
    const sim = createSim({ seed: 21, inflow: true, inflowTarget: 60, maxBodies: 200 });
    sim.view.zoom = sim.p.zoomMin; // from the farthest zoom-out the screen edge is the universe's edge
    const seen = new Map<
      number,
      { body: Body; from: string; off: boolean; far: boolean; inward: boolean; t: number }
    >();
    for (let i = 0; i < 90 / sim.p.dt; i++) {
      step(sim);
      for (const b of sim.bodies) {
        if (!b.arrived || seen.has(b.id)) continue;
        const q = project(sim, b);
        seen.set(b.id, {
          body: b,
          from: b.arrived,
          off: Math.abs(q.x - 500) > 500 || Math.abs(q.y - 300) > 300,
          far: b.z > 1100,
          inward: (b.x - 500) * b.vx + (b.y - 300) * b.vy < 0,
          t: sim.time
        });
      }
    }
    const recs = [...seen.values()];
    expect(recs.length).toBeGreaterThan(20);
    expect(recs.every(r => r.off || r.far)).toBe(true);
    expect(recs.filter(r => r.from !== 'far away').every(r => r.inward)).toBe(true);
    expect(sim.bodies.length).toBeGreaterThan(30);
    expect(new Set(recs.map(r => r.from)).size).toBeGreaterThanOrEqual(4);
  });

  it('brings nothing in when it is switched off', () => {
    const sim = createSim({ seed: 21 });
    seedDrift(sim);
    run(sim, 15);
    expect(sim.stats.arrived).toBe(0);
  });
});
