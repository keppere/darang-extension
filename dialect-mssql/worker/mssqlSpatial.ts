// SQL Server's own binary form of `geography` and `geometry` ([MS-SSCLRT] 2.1) as the WKT text its `.ToString()` gives
// (1.6.0 UAT R-3): the grid showed the raw bytes. Pure; anything it does not read (compound curves, curve polygons, a
// malformed value) gives `undefined`, and the caller keeps the hex.

const OGC_NAMES: Record<number, string> = {
  1: 'POINT',
  2: 'LINESTRING',
  3: 'POLYGON',
  4: 'MULTIPOINT',
  5: 'MULTILINESTRING',
  6: 'MULTIPOLYGON',
  7: 'GEOMETRYCOLLECTION',
  8: 'CIRCULARSTRING'
};
const FULL_GLOBE = 11;

const HAS_Z = 0x01;
const HAS_M = 0x02;
const SINGLE_POINT = 0x08;
const SINGLE_SEGMENT = 0x10;

interface Shape {
  parent: number;
  figure: number;
  type: number;
}

interface Parsed {
  points: number[][];
  figures: number[];
  shapes: Shape[];
}

class Reader {
  private offset = 0;
  constructor(private readonly bytes: Buffer) {}
  int32(): number {
    const value = this.bytes.readInt32LE(this.offset);
    this.offset += 4;
    return value;
  }
  byte(): number {
    return this.bytes.readUInt8(this.offset++);
  }
  double(): number {
    const value = this.bytes.readDoubleLE(this.offset);
    this.offset += 8;
    return value;
  }
}

/** The points, figures and shapes of a value; geography stores latitude first, WKT puts longitude first. */
function parse(bytes: Buffer, isGeography: boolean): Parsed | undefined {
  const r = new Reader(bytes);
  r.int32(); // SRID: `.ToString()` leaves it out too.
  const version = r.byte();
  if (version !== 1 && version !== 2) return undefined;
  const props = r.byte();
  const count = props & SINGLE_POINT ? 1 : props & SINGLE_SEGMENT ? 2 : r.int32();
  const points: number[][] = [];
  for (let i = 0; i < count; i++) {
    const a = r.double();
    const b = r.double();
    points.push(isGeography ? [b, a] : [a, b]);
  }
  for (const flag of [HAS_Z, HAS_M]) {
    if (props & flag) for (const point of points) point.push(r.double());
  }
  if (props & (SINGLE_POINT | SINGLE_SEGMENT)) {
    return {
      points,
      figures: [0],
      shapes: [{ parent: -1, figure: 0, type: props & SINGLE_POINT ? 1 : 2 }]
    };
  }
  const figures: number[] = [];
  const figureCount = r.int32();
  for (let i = 0; i < figureCount; i++) {
    r.byte(); // ring or stroke: the shape type already says which
    figures.push(r.int32());
  }
  const shapes: Shape[] = [];
  const shapeCount = r.int32();
  for (let i = 0; i < shapeCount; i++) {
    shapes.push({ parent: r.int32(), figure: r.int32(), type: r.byte() });
  }
  return { points, figures, shapes };
}

const coordinate = (point: number[]): string => point.join(' ');

function figurePoints(p: Parsed, figure: number): number[][] {
  const end = figure + 1 < p.figures.length ? p.figures[figure + 1] : p.points.length;
  return p.points.slice(p.figures[figure], end);
}

/** The figures of a point, line or polygon shape: up to the next shape that has any. */
function shapeFigures(p: Parsed, index: number): number[] {
  const start = p.shapes[index].figure;
  if (start < 0) return [];
  const next = p.shapes.slice(index + 1).find(shape => shape.figure >= 0)?.figure;
  const end = next ?? p.figures.length;
  return Array.from({ length: end - start }, (_, i) => start + i);
}

/** The body after the type name, without it: `(1 2, 3 4)`, or `EMPTY`. */
function shapeBody(p: Parsed, index: number): string | undefined {
  const shape = p.shapes[index];
  const ring = (figure: number) => `(${figurePoints(p, figure).map(coordinate).join(', ')})`;
  const figures = shapeFigures(p, index);
  switch (shape.type) {
    case 1:
    case 2:
    case 8:
      return figures.length === 0 ? 'EMPTY' : ring(figures[0]);
    case 3:
      return figures.length === 0 ? 'EMPTY' : `(${figures.map(ring).join(', ')})`;
    case 4:
    case 5:
    case 6:
    case 7: {
      const children = p.shapes.flatMap((child, i) => (child.parent === index ? [i] : []));
      if (children.length === 0) return 'EMPTY';
      const parts = children.map(child =>
        shape.type === 7 ? shapeText(p, child) : shapeBody(p, child)
      );
      return parts.some(part => part === undefined) ? undefined : `(${parts.join(', ')})`;
    }
    default:
      return undefined;
  }
}

function shapeText(p: Parsed, index: number): string | undefined {
  const type = p.shapes[index].type;
  if (type === FULL_GLOBE) return 'FULLGLOBE';
  const name = OGC_NAMES[type];
  const body = name ? shapeBody(p, index) : undefined;
  return body === undefined ? undefined : body === 'EMPTY' ? `${name} EMPTY` : `${name} ${body}`;
}

/** WKT for a `geography` or `geometry` value, as SQL Server's `.ToString()` writes it; undefined when it can't. */
export function spatialToText(bytes: Buffer, isGeography: boolean): string | undefined {
  try {
    const parsed = parse(bytes, isGeography);
    if (!parsed || parsed.shapes.length === 0) return undefined;
    return shapeText(parsed, 0);
  } catch {
    // A value shorter than its counts say: shown as bytes, as before.
    return undefined;
  }
}
