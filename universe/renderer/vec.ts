import type { Vec3 } from './types';
import { clamp } from '@shared/utils/math';

export const TWO_PI = Math.PI * 2;

/** A seeded random generator (mulberry32): the same seed always gives the same universe. */
export function createRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random unit vector, uniform over the sphere. */
export function randomUnit(rand: () => number): Vec3 {
  const z = 2 * rand() - 1;
  const t = rand() * TWO_PI;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(t), s * Math.sin(t), z];
}

export function unit3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Two unit vectors perpendicular to the unit vector `a` (and to each other). */
export function perp(a: Vec3): [Vec3, Vec3] {
  const h: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const c: Vec3 = [h[1] * a[2] - h[2] * a[1], h[2] * a[0] - h[0] * a[2], h[0] * a[1] - h[1] * a[0]];
  const l = Math.hypot(c[0], c[1], c[2]) || 1;
  const e1: Vec3 = [c[0] / l, c[1] / l, c[2] / l];
  const e2: Vec3 = [
    a[1] * e1[2] - a[2] * e1[1],
    a[2] * e1[0] - a[0] * e1[2],
    a[0] * e1[1] - a[1] * e1[0]
  ];
  return [e1, e2];
}

/** A random unit vector within `spread` radians of the unit vector `axis`. */
export function coneDir(rand: () => number, axis: Vec3, spread: number): Vec3 {
  const cosT = 1 - rand() * (1 - Math.cos(spread));
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = rand() * TWO_PI;
  const [e1, e2] = perp(axis);
  const c = Math.cos(phi) * sinT;
  const s = Math.sin(phi) * sinT;
  return [
    axis[0] * cosT + c * e1[0] + s * e2[0],
    axis[1] * cosT + c * e1[1] + s * e2[1],
    axis[2] * cosT + c * e1[2] + s * e2[2]
  ];
}

/** A standard normal number (Box–Muller). */
export function gauss(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(TWO_PI * rand());
}

/** Tanner Helland's blackbody approximation, K → [r, g, b]: a star's colour comes from its temperature. */
export function rgbOfKelvin(k: number): Vec3 {
  const t = clamp(k, 1000, 40000) / 100;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [clamp(r, 0, 255) | 0, clamp(g, 0, 255) | 0, clamp(b, 0, 255) | 0];
}
