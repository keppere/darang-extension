import { describe, expect, it } from 'vitest';
import { hierarchyIdToText } from './mssqlHierarchyId';

// Bytes and text read from SQL Server 2022: `CAST(h AS varbinary(892))` and `h.ToString()`, covering every range's
// bounds, dotted levels and negative labels.
const SAMPLES: [string, string][] = [
  ['0x', '/'],
  ['0x48', '/0/'],
  ['0x58', '/1/'],
  ['0x78', '/3/'],
  ['0x84', '/4/'],
  ['0x9C', '/7/'],
  ['0xA2', '/8/'],
  ['0xBE', '/15/'],
  ['0xC110', '/16/'],
  ['0xDBF0', '/79/'],
  ['0xE00440', '/80/'],
  ['0xEEEFC0', '/1103/'],
  ['0xF00088', '/1104/'],
  ['0xF7DDF8', '/5199/'],
  ['0xF80000000220', '/5200/'],
  ['0xFBFFFFBF77E0', '/4294972495/'],
  ['0xFC00000000000110', '/4294972496/'],
  ['0xFFFFF7FFFFDFBBF0', '/281479271683151/'],
  ['0x3F80', '/-1/'],
  ['0x3880', '/-8/'],
  ['0x2DF8', '/-9/'],
  ['0x2088', '/-72/'],
  ['0x1BEEFC', '/-73/'],
  ['0x180044', '/-4168/'],
  ['0x17FFFFBF77E0', '/-4169/'],
  ['0x140000000220', '/-4294971464/'],
  ['0x13FFF7FFFFDFBBF0', '/-4294971465/'],
  ['0x1000000000000110', '/-281479271682120/'],
  ['0x5B5E', '/1/2/3/'],
  ['0x6340', '/1.2/'],
  ['0x639F08', '/1.2.3/4/'],
  ['0x447C04D16640', '/-1.5/100.-20/'],
  ['0x5252', '/0.0/0/'],
  ['0xE04DFDB03FF0000A1CC640', '/123/4567/89012/']
];

describe('hierarchyIdToText (1.6.0 UAT R-3)', () => {
  it.each(SAMPLES)('reads %s as %s', (hex, text) => {
    expect(hierarchyIdToText(Buffer.from(hex.slice(2), 'hex'))).toBe(text);
  });

  it('gives up on bytes that are not a hierarchyid', () => {
    expect(hierarchyIdToText(Buffer.from('E0', 'hex'))).toBeUndefined();
    expect(hierarchyIdToText(Buffer.from('6000', 'hex'))).toBeUndefined();
    expect(hierarchyIdToText(Buffer.from('C0F0', 'hex'))).toBeUndefined();
  });
});
