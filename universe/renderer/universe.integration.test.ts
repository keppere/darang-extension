/**
 * Long runs of the Home universe: minutes of simulated time over hundreds of bodies. They take a minute or more, so
 * (like the other `*.integration.test.ts`) CI does not run them; run them by hand after changing the physics:
 *   npx vitest run src/components/universe/universe.integration.test.ts
 */
import { describe, expect, it, vi } from 'vitest';
import { addBody, createSim, totals } from './bodies';
import { project } from './camera';
import { step } from './engine';
import { addSatellites, seedDrift, seedSolar } from './seeds';
import type { Body, Params, Sim } from './types';

vi.setConfig({ testTimeout: 600_000 });

const open = (extra: Partial<Params> = {}): Sim =>
  createSim({ bounds: false, width: 2000, height: 2000, ...extra });

const run = (sim: Sim, seconds: number): void => {
  const n = Math.round(seconds / sim.p.dt);
  for (let i = 0; i < n; i++) step(sim);
};

describe('the whole universe, for minutes', () => {
  it('stays finite and under the body limit for 5 minutes from three seeds', () => {
    for (const seed of [1, 2, 3]) {
      const sim = createSim({ seed });
      seedDrift(sim);
      run(sim, 300);
      const bad = sim.bodies.some(
        b => ![b.x, b.y, b.z, b.vx, b.vy, b.vz, b.m].every(Number.isFinite)
      );
      expect(bad).toBe(false);
      expect(sim.bodies.length).toBeLessThanOrEqual(sim.p.maxBodies + 14);
    }
  });

  it('keeps the real solar system whole for 20 minutes: no collision, none left, every orbit within 15%, energy steady', () => {
    const sim = createSim({ seed: 11 });
    const sun = seedSolar(sim);
    const planets = sim.bodies.filter(b => b.named);
    const dist = (p: Body): number => Math.hypot(p.x - sun.x, p.y - sun.y, p.z - sun.z);
    const a0 = planets.map(dist);
    const lo = [...a0];
    const hi = [...a0];
    const e0 = totals(sim).energy;
    for (let i = 0; i < 1200 / sim.p.dt; i++) {
      step(sim);
      if (i % 12 === 0) {
        planets.forEach((p, k) => {
          const d = dist(p);
          lo[k] = Math.min(lo[k]!, d);
          hi[k] = Math.max(hi[k]!, d);
        });
      }
    }
    const swing = Math.max(...planets.map((_p, k) => (hi[k]! - lo[k]!) / a0[k]!));
    expect(planets.every(p => sim.bodies.includes(p))).toBe(true);
    expect(sim.stats).toMatchObject({ gone: 0, merges: 0, bounces: 0, shatters: 0 });
    expect(swing).toBeLessThan(0.15);
    expect(Math.abs((totals(sim).energy - e0) / e0)).toBeLessThan(0.005);
  });

  it('keeps a moon with its planet for 10 minutes, going round it many times', () => {
    const sim = open();
    const sun = addBody(sim, 'star', 120, 1000, 1000, 0, 0, { z: 300, burned: 0 });
    addSatellites(sim, sun, 300, 4, 0);
    const moon = sim.bodies.find(b => b.kind === 'dust')!;
    const host = sim.bodies
      .filter(b => b.kind === 'planet')
      .sort(
        (a, b) =>
          Math.hypot(a.x - moon.x, a.y - moon.y, a.z - moon.z) -
          Math.hypot(b.x - moon.x, b.y - moon.y, b.z - moon.z)
      )[0]!;
    const d0 = Math.hypot(host.x - moon.x, host.y - moon.y, host.z - moon.z);
    let dmax = 0;
    let turns = 0;
    let lastA = Math.atan2(moon.y - host.y, moon.x - host.x);
    for (let i = 0; i < 600 / sim.p.dt; i++) {
      step(sim);
      if (i % 12 === 0) {
        dmax = Math.max(dmax, Math.hypot(host.x - moon.x, host.y - moon.y, host.z - moon.z));
        const a = Math.atan2(moon.y - host.y, moon.x - host.x);
        let da = a - lastA;
        while (da > Math.PI) da -= 2 * Math.PI;
        while (da < -Math.PI) da += 2 * Math.PI;
        turns += da;
        lastA = a;
      }
    }
    expect(dmax).toBeLessThan(1.6 * d0);
    expect(Math.abs(turns) / (2 * Math.PI)).toBeGreaterThan(5);
  });

  it('keeps the universe populated by inflow for 10 minutes, with every arrival beyond the edge when it appears', () => {
    const sim = createSim({ seed: 21, inflow: true });
    seedDrift(sim);
    sim.view.zoom = sim.p.zoomMin; // from the farthest zoom-out the screen edge is the edge of the universe
    const counts: number[] = [];
    const seen = new Map<number, { off: boolean; far: boolean; inward: boolean; from: string }>();
    let systemsInView = 0;
    for (let i = 0; i < 600 / sim.p.dt; i++) {
      step(sim);
      for (const b of sim.bodies) {
        if (!b.arrived || seen.has(b.id)) continue;
        const q = project(sim, b);
        seen.set(b.id, {
          off: Math.abs(q.x - 500) > 500 || Math.abs(q.y - 300) > 300,
          far: b.z > 1100,
          inward: (b.x - 500) * b.vx + (b.y - 300) * b.vy < 0,
          from: b.arrived
        });
        if (
          b.kind === 'star' &&
          sim.events.some(e => e.text.includes(`#${b.id} `) && e.text.includes('with planets'))
        ) {
          for (const g of sim.bodies.filter(
            o => Math.hypot(o.x - b.x, o.y - b.y, o.z - b.z) < 140
          )) {
            const p = project(sim, g);
            if (Math.abs(p.x - 500) <= 500 && Math.abs(p.y - 300) <= 300 && p.front)
              systemsInView++;
          }
        }
      }
      if (i % 1200 === 0 && sim.time > 60) counts.push(sim.bodies.length);
    }
    const recs = [...seen.values()];
    expect(recs.length).toBeGreaterThan(40);
    expect(recs.every(r => r.off || r.far)).toBe(true);
    expect(recs.filter(r => r.from !== 'far away').every(r => r.inward)).toBe(true);
    expect(systemsInView).toBe(0);
    expect(counts.reduce((a, b) => a + b, 0) / counts.length).toBeGreaterThanOrEqual(120);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(80);
  });

  it('gets 12% or more of all rocks through a full orbit in 5 minutes (it was 3–6% before the satellites)', () => {
    const G = 8;
    const share = (seed: number): number => {
      const sim = createSim({ seed });
      seedDrift(sim);
      const rocks = sim.bodies.filter(b => b.kind === 'planet' || b.kind === 'dust');
      const primaryOf = (b: Body): Body | null => {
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
        if (!best) return null;
        const d = Math.hypot(best.x - b.x, best.y - b.y, best.z - b.z);
        const v2 = (b.vx - best.vx) ** 2 + (b.vy - best.vy) ** 2 + (b.vz - best.vz) ** 2;
        return 0.5 * v2 - (G * (best.m + b.m)) / d < 0 && d < 400 ? best : null;
      };
      const track = new Map<
        Body,
        { o: Body; ang: number; last: [number, number, number, number] | null }
      >();
      for (const b of rocks) {
        const o = primaryOf(b);
        if (o) track.set(b, { o, ang: 0, last: null });
      }
      for (let s = 0; s < 300; s++) {
        run(sim, 1);
        for (const [b, t] of track) {
          if (b.dead || t.o.dead) continue;
          const rx = b.x - t.o.x;
          const ry = b.y - t.o.y;
          const rz = b.z - t.o.z;
          const d = Math.hypot(rx, ry, rz);
          if (t.last) {
            const dot = (rx * t.last[0] + ry * t.last[1] + rz * t.last[2]) / (d * t.last[3]);
            t.ang += Math.acos(Math.max(-1, Math.min(1, dot)));
          }
          t.last = [rx, ry, rz, d];
        }
      }
      let done = 0;
      for (const [b, t] of track) if (!b.dead && !t.o.dead && t.ang > 2 * Math.PI) done++;
      return done / rocks.length;
    };
    for (const seed of [1, 2, 3]) expect(share(seed)).toBeGreaterThanOrEqual(0.12);
  });
});
