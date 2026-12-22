/**
 * The universe: the data the physics, the drawing and the pointer all share.
 *
 * Units: positions in px, time in s, mass in "units" (a planet is ~10, a star ~100, a black hole ~200). Everything is slow
 * on purpose: an orbit takes a minute, a drift is a few px/s. The universe is a box (width × height) that is very deep:
 * the camera sits at z = −focal looking toward +z, so a body at depth z is drawn at scale focal / (focal + z).
 */

export type Kind = 'dust' | 'planet' | 'star' | 'dwarf' | 'hole';

/** An x, y, z triple (a position, a velocity or a direction). */
export type Vec3 = [number, number, number];

export interface Params {
  seed: number;
  /** The size of the tab, px: the universe's width and height at depth 0. */
  width: number;
  height: number;
  /** The camera sits at z = −focal; a body at depth z is drawn at scale focal / (focal + z). */
  focal: number;
  /** The far limit: by then a star is a 2 px speck and a planet is under a pixel. */
  zMax: number;
  /** The camera orbits the vertical line through (width / 2, z = pivotZ). */
  pivotZ: number;
  G: number;
  /** Horizon constant: a black hole's radius is 2 G m / c2 (a 200-mass hole is 2.5 px across). */
  c2: number;
  /** Fixed integration step, s. */
  dt: number;
  /** Plummer softening, as a fraction of the two radii. */
  soft: number;
  /** A rock's radius is rockK · m^(1/3). */
  rockK: number;
  starK: number;
  /** The farthest the camera zooms out; the edge of the universe is exactly the view at this zoom. */
  zoomMin: number;
  zoomMax: number;
  maxBodies: number;
  /** Above this many bodies the smallest dust is swept away as gas, so debris cannot pile up for ever. */
  softCap: number;
  /** Below this mass a rock is dust. */
  dustMax: number;
  igniteMass: number;
  /** A star this light or lighter never runs out of fuel. */
  immortalMass: number;
  supernovaMass: number;
  pairMass: number;
  dwarfMax: number;
  /** Seconds a 100-mass star would burn (a heavier star burns far faster: ∝ m^-2.5). */
  starLife: number;
  /** Heat cools with this time constant, s. */
  coolTau: number;
  restitution: number;
  shatterRatio: number;
  ejectaMinMass: number;
  speedMax: number;
  /** A body that leaves the screen (sideways, past the camera or beyond the far limit) is removed. */
  bounds: boolean;
  /** New bodies arrive from beyond the edges (and from far away) when the universe is thin. */
  inflow: boolean;
  /** The population the inflow works toward. */
  inflowTarget: number;
  /** Arrivals per second when the universe is empty; it falls to nothing as the population reaches the target. */
  inflowRate: number;
}

/** The physics at the size the tuning was done at: 1000 × 600. */
export const DEFAULT_PARAMS: Params = {
  seed: 7,
  width: 1000,
  height: 600,
  focal: 480,
  zMax: 1600,
  pivotZ: 250,
  G: 8,
  c2: 1280,
  dt: 1 / 120,
  soft: 0.35,
  rockK: 1.45,
  starK: 2.3,
  zoomMin: 0.5,
  zoomMax: 5,
  maxBodies: 480,
  softCap: 300,
  dustMax: 1.5,
  igniteMass: 60,
  immortalMass: 130,
  supernovaMass: 300,
  pairMass: 650,
  dwarfMax: 160,
  starLife: 6000,
  coolTau: 12,
  restitution: 0.4,
  shatterRatio: 3,
  ejectaMinMass: 30,
  speedMax: 400,
  bounds: true,
  inflow: false,
  inflowTarget: 200,
  inflowRate: 1.5
};

/** Samples of where a body has been, in a ring buffer. */
export interface Trail {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  n: number;
  head: number;
  /** When the next sample is due, on the simulation clock. */
  at: number;
}

export interface Body {
  id: number;
  kind: Kind;
  m: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ax: number;
  ay: number;
  az: number;
  /** Where it was one step ago (the swept collision test uses the segment). */
  px: number;
  py: number;
  pz: number;
  r: number;
  /** Energy kept from collisions, px²/s²; at its binding energy the body blows apart. */
  heat: number;
  /** A star's fuel burned, 0 → 1. */
  burned: number;
  /** When a dwarf formed, s (−1: not a dwarf). */
  died: number;
  /** A black hole's accretion glow, in swallowed mass. */
  flare: number;
  dead: boolean;
  /** Bodies of one group do not collide until `graceUntil` (a blast's fragments, a body just thrown). */
  group: number;
  graceUntil: number;
  /** How a rock is painted. */
  hue: number;
  sat: number;
  lit: number;
  name?: string;
  /** A real planet: stays a planet however light, and keeps its drawn size (scaled with the cube root of its mass). */
  named?: boolean;
  fixedR?: number;
  fixedM?: number;
  ring?: boolean;
  /** A star's temperature, K, when it is not worked out from its mass. */
  tempK?: number;
  /** Where it drifted in from, if it arrived rather than was seeded. */
  arrived?: string;
  trail?: Trail;
}

/** A flash or a shock ring, drawn for a moment. */
export interface Fx {
  type: 'flash' | 'ring';
  x: number;
  y: number;
  z: number;
  r: number;
  /** How fast it grows, px/s. */
  vr: number;
  age: number;
  life: number;
  /** r, g, b (0–255): a colour worked out from physics (a star's temperature), not a design colour. */
  color: Vec3;
}

/** The camera: it orbits the middle of the scene, zooms (a lens) and is shifted on screen so a zoom can aim at the pointer. */
export interface View {
  yaw: number;
  pitch: number;
  zoom: number;
  panX: number;
  panY: number;
}

export interface Stats {
  arrived: number;
  gone: number;
  merges: number;
  bounces: number;
  shatters: number;
  supernovae: number;
  disruptions: number;
  swallowed: number;
  ignitions: number;
}

export interface Sim {
  p: Params;
  rand: () => number;
  bodies: Body[];
  /** Bodies made this step; they join the others at its end. */
  queue: Body[];
  fx: Fx[];
  /** What just happened, newest first. */
  events: Array<{ t: number; text: string }>;
  time: number;
  view: View;
  nextId: number;
  stats: Stats;
}

/** Where a point shows on the screen (see `project`). */
export interface Projected {
  x: number;
  y: number;
  /** Size scale on screen (focal / distance × zoom). */
  s: number;
  /** The same without the zoom. */
  k: number;
  /** Camera-space z. */
  depth: number;
  /** Distance along the line of sight; at ≤ 0 the body is behind the camera. */
  dist: number;
  front: boolean;
}

export interface PathPoint {
  t: number;
  x: number;
  y: number;
  z: number;
}

export interface Prediction {
  points: PathPoint[];
  /** How the path ends: touching another body, leaving the universe, or after the whole horizon. */
  end: 'collision' | 'leaves' | 'horizon';
  other: Body | null;
  /** When it ends, s. */
  t: number;
}
