import { reachOf } from './bodies';
import { isOutside } from './camera';
import type { Body, PathPoint, Prediction, Sim } from './types';

/** How many of the strongest pullers the prediction follows (they carry nearly all of the force on the body). */
const PULLERS = 30;

/**
 * Where the body will go if nothing is changed: a point every half second, and how it ends. It is the real physics (the
 * same gravity, softening and integrator) among the body and the 30 bodies that pull on it hardest; the rest are
 * ignored, and so are merges that do not involve the body. It stops when the body would touch one of them
 * (end: 'collision', other: that body), or leave the universe (end: 'leaves'), or after `seconds` (end: 'horizon').
 */
export function predictPath(sim: Sim, body: Body, seconds = 40, dt = 1 / 30): Prediction {
  const p = sim.p;
  const rank: Array<[number, Body]> = [];
  for (const o of sim.bodies) {
    if (o === body || o.dead) continue;
    const dx = o.x - body.x;
    const dy = o.y - body.y;
    const dz = o.z - body.z;
    rank.push([o.m / (dx * dx + dy * dy + dz * dz + 400), o]);
  }
  rank.sort((a, b) => b[0] - a[0]);
  const S: Body[] = [body, ...rank.slice(0, PULLERS).map(r => r[1])];
  const n = S.length;
  const X = Float64Array.from(S, b => b.x);
  const Y = Float64Array.from(S, b => b.y);
  const Z = Float64Array.from(S, b => b.z);
  const VX = Float64Array.from(S, b => b.vx);
  const VY = Float64Array.from(S, b => b.vy);
  const VZ = Float64Array.from(S, b => b.vz);
  const AX = new Float64Array(n);
  const AY = new Float64Array(n);
  const AZ = new Float64Array(n);
  const M = Float64Array.from(S, b => b.m);
  const Rr = Float64Array.from(S, b => b.r);
  const reach = S.map(o => reachOf(body, o));
  const accel = (): void => {
    AX.fill(0);
    AY.fill(0);
    AZ.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = X[j]! - X[i]!;
        const dy = Y[j]! - Y[i]!;
        const dz = Z[j]! - Z[i]!;
        const sr = p.soft * (Rr[i]! + Rr[j]!);
        const q = dx * dx + dy * dy + dz * dz + sr * sr;
        const inv = p.G / (q * Math.sqrt(q));
        AX[i]! += dx * M[j]! * inv;
        AY[i]! += dy * M[j]! * inv;
        AZ[i]! += dz * M[j]! * inv;
        AX[j]! -= dx * M[i]! * inv;
        AY[j]! -= dy * M[i]! * inv;
        AZ[j]! -= dz * M[i]! * inv;
      }
    }
  };
  const points: PathPoint[] = [{ t: 0, x: X[0]!, y: Y[0]!, z: Z[0]! }];
  const every = Math.max(1, Math.round(0.5 / dt));
  const steps = Math.ceil(seconds / dt);
  const probe = { x: 0, y: 0, z: 0, r: body.r };
  let end: Prediction['end'] = 'horizon';
  let other: Body | null = null;
  let tEnd = seconds;
  accel();
  for (let s = 1; s <= steps; s++) {
    for (let i = 0; i < n; i++) {
      VX[i]! += 0.5 * dt * AX[i]!;
      VY[i]! += 0.5 * dt * AY[i]!;
      VZ[i]! += 0.5 * dt * AZ[i]!;
      X[i]! += VX[i]! * dt;
      Y[i]! += VY[i]! * dt;
      Z[i]! += VZ[i]! * dt;
    }
    accel();
    for (let i = 0; i < n; i++) {
      VX[i]! += 0.5 * dt * AX[i]!;
      VY[i]! += 0.5 * dt * AY[i]!;
      VZ[i]! += 0.5 * dt * AZ[i]!;
    }
    const t = s * dt;
    let stop = false;
    for (let j = 1; j < n; j++) {
      const dx = X[j]! - X[0]!;
      const dy = Y[j]! - Y[0]!;
      const dz = Z[j]! - Z[0]!;
      if (dx * dx + dy * dy + dz * dz < reach[j]! * reach[j]!) {
        end = 'collision';
        other = S[j]!;
        stop = true;
        break;
      }
    }
    if (!stop && p.bounds) {
      probe.x = X[0]!;
      probe.y = Y[0]!;
      probe.z = Z[0]!;
      if (isOutside(sim, probe)) {
        end = 'leaves';
        stop = true;
      }
    }
    if (stop || s % every === 0 || s === steps) points.push({ t, x: X[0]!, y: Y[0]!, z: Z[0]! });
    if (stop) {
      tEnd = t;
      break;
    }
  }
  return { points, end, other, t: tEnd };
}
