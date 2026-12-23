import type { Projected, Sim } from './types';
import { clamp } from '@shared/utils/math';

interface Point {
  x: number;
  y: number;
  z: number;
}

/**
 * Where a point shows on the screen. The camera orbits the middle of the scene: the world is turned by `view.yaw` (about
 * the vertical axis) and then `view.pitch` (about the horizontal one) around (width / 2, height / 2, pivotZ), looked at
 * from z = −focal with perspective, then magnified by `view.zoom`. `s` is the size scale on screen (focal / distance ×
 * zoom), with no limit: a body at the camera is infinitely big. At `dist` ≤ 0 the body is behind the camera (`front` is
 * false) and is not drawn. `depth` is the camera-space z, which `unproject` takes back.
 */
export function project(sim: Sim, b: Point): Projected {
  const { width: W, height: H, focal, pivotZ } = sim.p;
  const { yaw, pitch, zoom, panX, panY } = sim.view;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const rx = b.x - W / 2;
  const ry = b.y - H / 2;
  const rz = b.z - pivotZ;
  const x1 = rx * cy + rz * sy;
  const z1 = -rx * sy + rz * cy;
  const y2 = ry * cp - z1 * sp;
  const z2 = ry * sp + z1 * cp;
  const zr = pivotZ + z2;
  const dist = focal + zr;
  const k = focal / Math.max(dist, 4);
  const s = k * zoom;
  return {
    x: W / 2 + panX + x1 * s,
    y: H / 2 + panY + y2 * s,
    s,
    k,
    depth: zr,
    dist,
    front: dist > 4
  };
}

/** The inverse: the world point that shows at screen (sx, sy) at camera-space depth `depth`. */
export function unproject(sim: Sim, sx: number, sy: number, depth: number): Point {
  const { width: W, height: H, focal, pivotZ } = sim.p;
  const { yaw, pitch, zoom, panX, panY } = sim.view;
  const s = (focal / Math.max(focal + depth, 4)) * zoom;
  const x1 = (sx - W / 2 - panX) / s;
  const y2 = (sy - H / 2 - panY) / s;
  const z2 = depth - pivotZ;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y1 = y2 * cp + z2 * sp; // undo the pitch
  const z1 = -y2 * sp + z2 * cp;
  const cyaw = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const rx = x1 * cyaw - z1 * syaw; // undo the yaw
  const rz = x1 * syaw + z1 * cyaw;
  return { x: W / 2 + rx, y: H / 2 + y1, z: pivotZ + rz };
}

/**
 * Zoom by the factor f (clamped to zoomMin–zoomMax) toward the screen point (sx, sy): the world point under the pointer
 * stays exactly under the pointer, whatever its depth. The screen mapping is centre + pan + offset·scale, so zooming by g
 * about M needs pan' = (1 − g)(M − centre) + g · pan. The view may not look beyond the edge of the universe, which is the
 * view at zoomMin with no pan: at zoom z that leaves (W / 2)(z / zoomMin − 1) px of pan either way, the same at every
 * depth, and none at zoomMin.
 */
export function zoomAt(sim: Sim, f: number, sx: number, sy: number): void {
  const { width: W, height: H, zoomMin, zoomMax } = sim.p;
  const v = sim.view;
  const z = clamp(v.zoom * f, zoomMin, zoomMax);
  const g = z / v.zoom;
  const limX = (W / 2) * (z / zoomMin - 1);
  const limY = (H / 2) * (z / zoomMin - 1);
  v.panX = clamp((1 - g) * (sx - W / 2) + g * v.panX, -limX, limX);
  v.panY = clamp((1 - g) * (sy - H / 2) + g * v.panY, -limY, limY);
  v.zoom = z;
}

/**
 * The edge of the universe is the view at the farthest zoom-out (the widest you can ever see), at the body's own depth:
 * the camera sees a pyramid, so the width that fits grows with distance. A body is outside when it passes the camera
 * (it has flown past the screen), the far limit zMax, or that edge (12% and 40 px of slack, so nothing you can see is
 * removed).
 */
export function isOutside(sim: Sim, b: Point & { r: number }): boolean {
  const { width: W, height: H, focal, zMax } = sim.p;
  const dist = focal + b.z;
  if (dist <= 2 || b.z > zMax) return true;
  const k = dist / focal / sim.p.zoomMin;
  return (
    Math.abs(b.x - W / 2) > (W / 2) * k * 1.12 + 40 + b.r ||
    Math.abs(b.y - H / 2) > (H / 2) * k * 1.12 + 40 + b.r
  );
}

/**
 * How much of a body is left as it nears the edge of the universe, 1 → 0. The edge is the original picture, not the
 * current view, so turning or zooming the camera never removes anything: a body fades over the last stretch before the
 * limit where it is deleted. At the farthest zoom-out that stretch is just off screen. It also fades over the last
 * 150 px before the far limit and the last 16 px before the camera.
 */
export function boundaryFade(sim: Sim, b: Point & { r: number }): number {
  const { width: W, height: H, focal, zMax } = sim.p;
  const dist = focal + b.z;
  const k = Math.max(dist, 4) / focal / sim.p.zoomMin;
  const wx = 0.12 * (W / 2) * k + 40 + b.r;
  const wy = 0.12 * (H / 2) * k + 40 + b.r;
  const fx = ((W / 2) * k * 1.12 + 40 + b.r - Math.abs(b.x - W / 2)) / wx;
  const fy = ((H / 2) * k * 1.12 + 40 + b.r - Math.abs(b.y - H / 2)) / wy;
  return clamp(Math.min(fx, fy, (zMax - b.z) / 150, (dist - 4) / 16), 0, 1);
}
