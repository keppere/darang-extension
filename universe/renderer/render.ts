import { starTemp, trailPoints } from './bodies';
import { boundaryFade, project } from './camera';
import { darken, rgba, type Rgb, type UniverseColors } from './colors';
import type { Body, Fx, PathPoint, Prediction, Projected, Sim } from './types';
import { labelsThatFit, type Label } from './layout';
import { rgbOfKelvin } from './vec';
import { clamp } from '@shared/utils/math';

/** What the user chose to see. */
export interface ViewSettings {
  /** Bodies leave a fading trail. */
  trails: boolean;
  /** Named bodies (the real planets) show their names. */
  names: boolean;
  /** Draw distance: bodies nearer than `near` or farther than `far` (px from the camera) are not drawn. The physics still runs. */
  near: number;
  far: number;
}

/** What is selected, and what is being done to it: drawn on the overlay. */
export interface Overlay {
  selected: Body | null;
  prediction: (Prediction & { body: Body }) | null;
  aim: 'aim' | 'orbit' | false;
  hover: Body | null;
  /** A body being thrown out: where the drag began, where it is, and the speed in depth the wheel has added. */
  spawn: { x0: number; y0: number; x: number; y: number; vz: number } | null;
}

/** How much of the old frame fades each frame while trails are on. */
const FADE = 0.1;
const TAU = Math.PI * 2;

const gain = (vs: ViewSettings): number => (vs.trails ? FADE * 1.1 : 1);

/** In front of the camera and inside the draw distance. */
export function isVisible(
  sim: Sim,
  vs: Pick<ViewSettings, 'near' | 'far'>,
  b: { x: number; y: number; z: number }
): boolean {
  const q = project(sim, b);
  return q.front && q.dist >= vs.near && q.dist <= vs.far;
}

/** Far things are a little dimmer. */
const fogOf = (q: Projected): number => Math.min(1, 0.4 + 0.6 * q.k);

/** Fade out over the last stretch before a draw-distance cut, and over the last 16 px before the camera, so nothing pops. */
const edgeFade = (p: Projected, vs: ViewSettings): number =>
  Math.max(
    0,
    Math.min(1, (p.dist - vs.near) / 60 + 0.02, (vs.far - p.dist) / 150 + 0.02, (p.dist - 4) / 16)
  );

/** A glow: a soft disc. On a dark page it adds light; on a light page it is an ordinary translucent disc. */
function glow(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  x: number,
  y: number,
  r: number,
  color: Rgb,
  alpha: number
): void {
  const a = alpha * gain(vs);
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(color, a));
  g.addColorStop(0.35, rgba(color, a * 0.35));
  g.addColorStop(1, rgba(color, 0));
  ctx.globalCompositeOperation = c.dark ? 'lighter' : 'source-over';
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

/** The direction (on screen) of the stars that shine on a body, and how much (by 3D distance). */
function lightOn(
  b: Body,
  p: Projected,
  suns: Body[],
  q: Map<Body, Projected>
): { dx: number; dy: number; k: number } {
  let lx = 0;
  let ly = 0;
  let k = 0;
  for (const st of suns) {
    const sp = q.get(st);
    if (!sp) continue;
    const dx3 = st.x - b.x;
    const dy3 = st.y - b.y;
    const dz3 = st.z - b.z;
    const d2 = dx3 * dx3 + dy3 * dy3 + dz3 * dz3 + 400;
    const w = (st.m * st.m * 0.0004) / d2;
    const sx = sp.x - p.x;
    const sy = sp.y - p.y;
    const l = Math.hypot(sx, sy) || 1;
    lx += (sx / l) * w;
    ly += (sy / l) * w;
    k += w;
  }
  const m = Math.hypot(lx, ly);
  return { dx: m ? lx / m : 0, dy: m ? ly / m : 0, k: Math.min(1, k) };
}

/* ------------------------------------------------------------------ the bodies */

function drawDust(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  b: Body,
  p: Projected,
  fog: number,
  L: { k: number }
): void {
  ctx.fillStyle = rgba(c.muted, (0.35 + 0.5 * L.k) * fog);
  ctx.beginPath();
  ctx.arc(p.x, p.y, Math.max(0.7, b.r * p.s), 0, TAU);
  ctx.fill();
}

function drawPlanet(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  b: Body,
  p: Projected,
  fog: number,
  L: { dx: number; dy: number; k: number }
): void {
  const r = Math.max(b.r * p.s, 0.9);
  // Dark page: lit sides are light. Light page: they are the mid tones and the shadow side is deep.
  const lit = c.dark ? 42 + 36 * L.k * b.lit : 40 + 22 * L.k * b.lit;
  const shade = c.dark ? Math.max(3, lit * 0.12) : Math.max(8, lit * 0.35);
  const g = ctx.createRadialGradient(
    p.x + L.dx * r * 0.5,
    p.y + L.dy * r * 0.5,
    0,
    p.x,
    p.y,
    r * 1.1
  );
  g.addColorStop(0, `hsl(${b.hue} ${b.sat}% ${lit}%)`);
  g.addColorStop(1, `hsl(${b.hue} ${b.sat * 0.6}% ${shade}%)`);
  ctx.globalAlpha = fog;
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = rgba(c.secondary, 0.35 + 0.2 * (1 - L.k));
  ctx.lineWidth = 0.6;
  ctx.stroke();
  if (b.ring) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-0.35);
    ctx.scale(1, 0.34);
    ctx.strokeStyle = rgba(c.warning, 0.6 * fog);
    ctx.lineWidth = Math.max(0.6, r * 0.4);
    ctx.beginPath();
    ctx.arc(0, 0, r * 2, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawDwarf(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  sim: Sim,
  b: Body,
  p: Projected,
  fog: number
): void {
  const warm = 0.12 + 0.7 * Math.exp(-(sim.time - b.died) / 60);
  const r = b.r * p.s;
  ctx.globalAlpha = fog;
  ctx.fillStyle = rgba(c.muted, 0.5 + 0.5 * warm);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;
  const hot = rgbOfKelvin(12000);
  glow(ctx, c, vs, p.x, p.y, r * 3.2, c.dark ? hot : darken(hot, 0.7), 0.35 * warm * fog);
}

function drawHeat(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  sim: Sim,
  b: Body,
  p: Projected,
  fog: number,
  bind: number
): void {
  if (!(bind > 0)) return;
  const g = Math.min(1, (3 * b.heat) / bind);
  if (!(g >= 0.08)) return;
  glow(
    ctx,
    c,
    vs,
    p.x,
    p.y,
    (b.r * (1.5 + 1.5 * g) + 2) * p.s,
    g > 0.6 ? c.error : c.warning,
    0.8 * g * fog
  );
  void sim;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  sim: Sim,
  b: Body,
  p: Projected,
  fog: number
): void {
  const temp = rgbOfKelvin(starTemp(b));
  const col = c.dark ? temp : darken(temp, 0.78); // a light page needs a darker star to be seen
  const pulse = 1 + 0.025 * Math.sin(sim.time * 3 + b.id);
  const r = b.r * p.s * pulse;
  glow(ctx, c, vs, p.x, p.y, Math.min(r * 3.2, 70 * p.s), col, c.dark ? 0.9 * fog : 0.6 * fog);
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  g.addColorStop(0, rgba(c.dark ? c.text : col, 0.9));
  g.addColorStop(0.16, rgba(col, 1));
  g.addColorStop(1, rgba(col, 0.55));
  ctx.globalAlpha = Math.min(1, fog + 0.15);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fill();
  if (!c.dark) {
    ctx.strokeStyle = rgba(c.text, 0.35);
    ctx.lineWidth = 0.7;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawHole(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  sim: Sim,
  b: Body,
  p: Projected,
  fog: number
): void {
  const r = Math.max(b.r, 2.2) * p.s;
  const fl = Math.min(1, b.flare / 200);
  glow(ctx, c, vs, p.x, p.y, r * 7, c.accent, (0.16 + 0.18 * fl) * fog);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(sim.time * 0.35 + b.id);
  ctx.scale(1, 0.34);
  ctx.lineWidth = r * 0.9;
  ctx.strokeStyle = rgba(c.warning, (0.35 + 0.5 * fl) * fog);
  ctx.beginPath();
  ctx.arc(0, 0, r * 2.6, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = r * 0.3;
  ctx.strokeStyle = rgba(c.warning, (0.5 + 0.4 * fl) * fog);
  ctx.beginPath();
  ctx.arc(0, 0, r * 2.1, 0, TAU);
  ctx.stroke();
  ctx.restore();
  // The hole itself: a hole in a dark page; a dark disc on a light one.
  ctx.fillStyle = rgba(c.dark ? c.bg : c.text, 1);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = rgba(c.dark ? c.text : c.warning, 0.85 * fog);
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 1.18, 0, TAU);
  ctx.stroke();
}

function drawFx(
  ctx: CanvasRenderingContext2D,
  c: UniverseColors,
  vs: ViewSettings,
  f: Fx,
  p: Projected
): void {
  const k = 1 - f.age / f.life;
  if (k <= 0) return;
  const col = c.dark ? f.color : darken(f.color, 0.7);
  if (f.type === 'flash') glow(ctx, c, vs, p.x, p.y, f.r * p.s * 2.2, col, 0.9 * k * k);
  else {
    ctx.strokeStyle = rgba(col, 0.55 * k);
    ctx.lineWidth = 2.2 * k + 0.4;
    ctx.beginPath();
    ctx.arc(p.x, p.y, f.r * p.s, 0, TAU);
    ctx.stroke();
  }
}

/** The bodies, far first, on the main canvas. With trails on, the old frame fades instead of being wiped. */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  sim: Sim,
  c: UniverseColors,
  vs: ViewSettings,
  scale: number
): void {
  const canvas = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (vs.trails) {
    // 'destination-out' erases by the alpha of what is painted, whatever its colour.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = FADE;
    ctx.fillStyle = rgba(c.text, 1);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  } else ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  const q = new Map<Body, Projected>();
  const order: Body[] = [];
  for (const b of sim.bodies) {
    const pq = project(sim, b);
    if (!pq.front || pq.dist < vs.near || pq.dist > vs.far) continue;
    q.set(b, pq);
    order.push(b);
  }
  order.sort((a, b) => q.get(b)!.depth - q.get(a)!.depth); // far first, near last
  const suns = order.filter(b => b.kind === 'star');

  for (const b of order) {
    const p = q.get(b)!;
    // A body smaller than a pixel fades with its size, so something that recedes shrinks until it cannot be seen.
    const speck = clamp((b.r * p.s - 0.06) / 0.5, 0, 1);
    const fog = fogOf(p) * edgeFade(p, vs) * speck * boundaryFade(sim, b);
    if (fog < 0.01) continue;
    if (b.kind === 'dust') drawDust(ctx, c, b, p, fog, lightOn(b, p, suns, q));
    else if (b.kind === 'planet') drawPlanet(ctx, c, b, p, fog, lightOn(b, p, suns, q));
    else if (b.kind === 'dwarf') drawDwarf(ctx, c, vs, sim, b, p, fog);
    else if (b.kind === 'star') drawStar(ctx, c, vs, sim, b, p, fog);
    else drawHole(ctx, c, vs, sim, b, p, fog);
    if (b.heat > 0 && b.kind !== 'star' && b.kind !== 'hole') {
      const bind = (0.6 * sim.p.G * b.m * b.m) / b.r;
      drawHeat(ctx, c, vs, sim, b, p, fog, bind);
    }
  }
  for (const f of sim.fx) {
    const p = project(sim, f);
    if (p.front && p.dist >= vs.near && p.dist <= vs.far) drawFx(ctx, c, vs, f, p);
  }
}

/* ------------------------------------------------------------------ the overlay */

function strokePath(
  octx: CanvasRenderingContext2D,
  sim: Sim,
  points: Array<{ x: number; y: number; z: number }>,
  colorOf: (i: number, n: number) => string,
  dashed: boolean
): void {
  octx.setLineDash(dashed ? [5, 5] : []);
  octx.lineWidth = 1.6;
  let prev: Projected | null = null;
  for (let i = 0; i < points.length; i++) {
    const P = project(sim, points[i]!);
    if (!P.front) {
      prev = null;
      continue;
    }
    if (prev) {
      octx.strokeStyle = colorOf(i, points.length);
      octx.beginPath();
      octx.moveTo(prev.x, prev.y);
      octx.lineTo(P.x, P.y);
      octx.stroke();
    }
    prev = P;
  }
  octx.setLineDash([]);
}

function drawSelection(
  octx: CanvasRenderingContext2D,
  sim: Sim,
  c: UniverseColors,
  ov: Overlay
): void {
  const b = ov.selected;
  if (!b || b.dead) return;
  const p = project(sim, b);
  // Where it came from: solid, fading into the past.
  const past = trailPoints(b);
  strokePath(octx, sim, past, (i, n) => rgba(c.accent, 0.1 + 0.75 * (i / n)), false);
  if (past.length > 2) {
    const s0 = project(sim, past[0]!);
    if (s0.front) {
      octx.strokeStyle = rgba(c.accent, 0.5);
      octx.beginPath();
      octx.arc(s0.x, s0.y, 3, 0, TAU);
      octx.stroke();
    }
  }
  // Where it is going: dashed, fading into the future, with a tick every 10 s and how it ends.
  const pr = ov.prediction;
  if (pr && pr.body === b) {
    const pts: PathPoint[] = pr.points;
    strokePath(octx, sim, pts, (i, n) => rgba(c.warning, 0.9 - 0.65 * (i / n)), true);
    octx.font = '10px system-ui, sans-serif';
    octx.fillStyle = rgba(c.warning, 0.9);
    for (const pt of pts) {
      if (pt.t > 0 && Math.abs(pt.t / 10 - Math.round(pt.t / 10)) < 1e-6) {
        const P = project(sim, pt);
        if (!P.front) continue;
        octx.beginPath();
        octx.arc(P.x, P.y, 2.2, 0, TAU);
        octx.fill();
        octx.fillText(`${Math.round(pt.t)}s`, P.x + 5, P.y - 4);
      }
    }
    const last = project(sim, pts[pts.length - 1]!);
    if (last.front && pr.end !== 'horizon') {
      const col = pr.end === 'collision' ? rgba(c.error, 0.95) : rgba(c.secondary, 0.9);
      octx.strokeStyle = col;
      octx.fillStyle = col;
      octx.lineWidth = 2;
      octx.beginPath();
      octx.moveTo(last.x - 5, last.y - 5);
      octx.lineTo(last.x + 5, last.y + 5);
      octx.moveTo(last.x + 5, last.y - 5);
      octx.lineTo(last.x - 5, last.y + 5);
      octx.stroke();
      octx.font = '11px system-ui, sans-serif';
      const o = pr.other;
      octx.fillText(
        pr.end === 'collision' && o ? `hits ${o.name ?? `${o.kind} #${o.id}`}` : 'leaves',
        last.x + 9,
        last.y + 4
      );
    }
  }
  // The selected body.
  // (Behind the camera the projection is mirrored, so nothing is drawn for a body that is not in front.)
  if (p.front) {
    octx.strokeStyle = rgba(c.text, 0.9);
    octx.lineWidth = 1.2;
    octx.beginPath();
    octx.arc(p.x, p.y, Math.max(b.r * p.s, 2) + 5, 0, TAU);
    octx.stroke();
  }
  // Aiming or choosing what to orbit: a line to the body under the pointer.
  if (ov.aim && ov.hover && ov.hover !== b) {
    const h = project(sim, ov.hover);
    if (p.front && h.front) {
      octx.setLineDash([3, 4]);
      octx.strokeStyle = rgba(c.text, 0.7);
      octx.beginPath();
      octx.moveTo(p.x, p.y);
      octx.lineTo(h.x, h.y);
      octx.stroke();
      octx.setLineDash([]);
    }
    if (h.front) {
      octx.strokeStyle = rgba(c.text, 0.7);
      octx.beginPath();
      octx.arc(h.x, h.y, Math.max(ov.hover.r * h.s, 2) + 5, 0, TAU);
      octx.stroke();
    }
  }
}

/**
 * The overlay is its own canvas, cleared every frame, so the trail fade never smears lines or text: the selected body's
 * past and future, names, and the body being thrown out.
 */
export function drawOverlay(
  octx: CanvasRenderingContext2D,
  sim: Sim,
  c: UniverseColors,
  vs: ViewSettings,
  ov: Overlay,
  scale: number
): void {
  const canvas = octx.canvas;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, canvas.width, canvas.height);
  octx.setTransform(scale, 0, 0, scale, 0, 0);
  drawSelection(octx, sim, c, ov);
  if (vs.names) {
    octx.font = '11px system-ui, -apple-system, sans-serif';
    octx.textBaseline = 'alphabetic';
    const labels: Label[] = [];
    for (const b of sim.bodies) {
      if (!b.name) continue;
      const p = project(sim, b);
      if (!p.front || p.dist < vs.near || p.dist > vs.far) continue;
      const alpha = fogOf(p) * edgeFade(p, vs) * boundaryFade(sim, b);
      if (alpha < 0.05) continue;
      const r = Math.max(b.r * p.s, 1.5);
      labels.push({
        text: b.name,
        x: p.x + r + 5,
        y: p.y - r - 2,
        width: octx.measureText(b.name).width,
        size: b.r,
        alpha
      });
    }
    for (const l of labelsThatFit(labels)) {
      octx.fillStyle = rgba(c.secondary, 0.9 * l.alpha);
      octx.fillText(l.text, l.x, l.y);
    }
  }
  const sp = ov.spawn;
  if (sp) {
    octx.strokeStyle = rgba(c.accent, 0.9);
    octx.lineWidth = 1.5;
    octx.beginPath();
    octx.moveTo(sp.x0, sp.y0);
    octx.lineTo(sp.x, sp.y);
    octx.stroke();
    octx.fillStyle = rgba(c.accent, 0.9);
    octx.beginPath();
    octx.arc(sp.x0, sp.y0, 3, 0, TAU);
    octx.fill();
    if (sp.vz) {
      octx.font = '12px system-ui, sans-serif';
      octx.fillText(
        `${Math.abs(sp.vz).toFixed(0)} px/s ${sp.vz > 0 ? 'away' : 'toward you'}`,
        sp.x + 10,
        sp.y - 8
      );
    }
  }
}
