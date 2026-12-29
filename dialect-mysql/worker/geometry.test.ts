import { describe, expect, it } from 'vitest';
import { mysqlGeometrySql } from '../shared/mysqlValues';
import { geometryText } from './geometry';

const NONE = new Set<number>();
const point = (srid: number, x: number, y: number) => {
  const bytes = Buffer.alloc(25);
  bytes.writeUInt32LE(srid, 0);
  bytes.writeUInt8(1, 4);
  bytes.writeUInt32LE(1, 5);
  bytes.writeDoubleLE(x, 9);
  bytes.writeDoubleLE(y, 17);
  return bytes;
};

describe('geometryText', () => {
  it('writes a point as the server does', () => {
    expect(geometryText(point(0, 1.25, -2.5), NONE)).toBe('POINT(1.25 -2.5)');
  });

  it('keeps the SRID, and writes the latitude first where the server does', () => {
    expect(geometryText(point(3857, 20, 10), new Set([4326]))).toBe('SRID=3857;POINT(20 10)');
    expect(geometryText(point(4326, 20, 10), new Set([4326]))).toBe('SRID=4326;POINT(10 20)');
  });

  it('names an empty collection', () => {
    const empty = Buffer.from('00000000010700000000000000', 'hex');
    expect(geometryText(empty, NONE)).toBe('GEOMETRYCOLLECTION EMPTY');
  });
});

describe('mysqlGeometrySql', () => {
  it('writes the text of a geometry with its SRID', () => {
    expect(mysqlGeometrySql('POINT(1 2)')).toBe("ST_GeomFromText('POINT(1 2)')");
    expect(mysqlGeometrySql('SRID=4326; POINT(1e+300 -2.5)')).toBe(
      "ST_GeomFromText('POINT(1e+300 -2.5)', 4326)"
    );
    expect(mysqlGeometrySql('GEOMETRYCOLLECTION EMPTY')).toBe(
      "ST_GeomFromText('GEOMETRYCOLLECTION EMPTY')"
    );
  });

  it('leaves every other text to be bound, so that nothing can end the literal', () => {
    expect(mysqlGeometrySql('nope')).toBeNull();
    expect(mysqlGeometrySql("POINT(1 2)'); DROP TABLE t; -- ")).toBeNull();
    expect(mysqlGeometrySql('SRID=1 OR 1;POINT(1 2)')).toBeNull();
    expect(mysqlGeometrySql('POINT(1 2)\\')).toBeNull();
  });
});
