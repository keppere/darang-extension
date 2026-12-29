// How geometry columns reach the results grid: as the text the server itself writes (`ST_AsText`), so that a cell can be
// edited and saved. The driver's own objects lose the kind of a geometry and its SRID.
import type { Pool, RowDataPacket } from 'mysql2/promise';

const KINDS = [
  '',
  'POINT',
  'LINESTRING',
  'POLYGON',
  'MULTIPOINT',
  'MULTILINESTRING',
  'MULTIPOLYGON',
  'GEOMETRYCOLLECTION'
];

/** Reads one WKB geometry after the other; `swapsAxes` writes the second coordinate first. */
class WkbReader {
  private at = 0;
  private isLittle = true;
  constructor(
    private readonly bytes: Buffer,
    private readonly swapsAxes: boolean
  ) {}

  private count(): number {
    const value = this.isLittle
      ? this.bytes.readUInt32LE(this.at)
      : this.bytes.readUInt32BE(this.at);
    this.at += 4;
    return value;
  }

  private coordinate(): number {
    const value = this.isLittle
      ? this.bytes.readDoubleLE(this.at)
      : this.bytes.readDoubleBE(this.at);
    this.at += 8;
    return value;
  }

  private position(): string {
    const first = this.coordinate();
    const second = this.coordinate();
    return this.swapsAxes ? `${second} ${first}` : `${first} ${second}`;
  }

  private list(item: () => string): string {
    return Array.from({ length: this.count() }, item).join(',');
  }

  private header(): number {
    this.isLittle = this.bytes[this.at] === 1;
    this.at += 1;
    return this.count();
  }

  private body(kind: number): string {
    const positions = () => this.list(() => this.position());
    const nested = (inner: () => string) => this.list(() => `(${inner()})`);
    switch (kind) {
      case 1:
        return this.position();
      case 2:
        return positions();
      case 3:
        return nested(positions);
      case 4:
        // MariaDB reads no parentheses around the points of a MULTIPOINT; MySQL reads both forms.
        return this.list(() => this.body(this.header()));
      case 5:
      case 6:
        return nested(() => this.body(this.header()));
      case 7:
        return this.list(() => this.geometry());
      default:
        throw new RangeError(`Unknown WKB type ${kind}`);
    }
  }

  geometry(): string {
    const kind = this.header();
    const body = this.body(kind);
    return body === '' ? `${KINDS[kind]} EMPTY` : `${KINDS[kind]}(${body})`;
  }
}

/**
 * The text of a geometry as the server stores it (4 bytes of SRID, then WKB): `POINT(1 2)`, with `SRID=4326;` in front when it
 * has one. `latLongSrids` are the SRIDs whose latitude the server writes first although it stores it second.
 */
export function geometryText(stored: Buffer, latLongSrids: ReadonlySet<number>): string {
  const srid = stored.readUInt32LE(0);
  const text = new WkbReader(stored.subarray(4), latLongSrids.has(srid)).geometry();
  return srid === 0 ? text : `SRID=${srid};${text}`;
}

/** The SRIDs of `latLongSrids` on this server: none on MariaDB and before MySQL 8, which have no such catalog. */
export async function readLatLongSrids(pool: Pool): Promise<ReadonlySet<number>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT SRS_ID AS srid FROM information_schema.ST_SPATIAL_REFERENCE_SYSTEMS
     WHERE DEFINITION LIKE 'GEOGCS%AXIS[%",NORTH],AXIS[%",EAST]%'`
  );
  return new Set(rows.map(row => Number(row.srid)));
}
