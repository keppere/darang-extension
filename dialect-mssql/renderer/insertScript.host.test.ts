import { describe, expect, it } from 'vitest';
import { mssqlInsertScript } from './insertScript';

describe('mssqlInsertScript.literal', () => {
  const literal = (value: unknown, type: string) =>
    mssqlInsertScript.literal(value, type, () => String(value));

  it('writes an exact number as text, whether the grid holds it as a number or as text', () => {
    expect(literal(-0.0001, 'MONEY')).toBe("N'-0.0001'");
    expect(literal('922337203685477.5807', 'MONEY')).toBe("N'922337203685477.5807'");
    expect(literal(-1.5e-101, 'DECIMAL(38,10)')).toBe(`N'-0.${'0'.repeat(100)}15'`);
    expect(literal(Number.NaN, 'DECIMAL(38,10)')).toBe('NULL');
    expect(literal(1.5e-7, 'DECIMAL(38,10)')).toBe("N'0.00000015'");
    expect(literal(-1e21, 'NUMERIC(38,0)')).toBe("N'-1000000000000000000000'");
    expect(literal(9.99e22, 'NUMERIC(38,0)')).toBe("N'99900000000000000000000'");
  });

  it('writes other numbers as numbers', () => {
    expect(literal(1.5e-7, 'FLOAT')).toBe('1.5e-7');
    expect(literal('9223372036854775807', 'BIGINT')).toBe('9223372036854775807');
  });
});
