// SQL Server's binary form of `hierarchyid` ([MS-SSCLRT] 2.1.1) as the path its `.ToString()` gives (1.6.0 UAT R-3).
// Each label is a prefix that picks a range, the offset into that range (bits `x`, mixed with fixed bits), and one bit:
// 1 ends the level (`/`), 0 continues it (`.`), and then the label is stored one higher. Zero bits after the last
// label are padding. Anything that does not read gives `undefined`, and the caller keeps the hex.

interface Pattern {
  min: number;
  /** The bits after the prefix up to the terminator: `x` is a value bit, `0`/`1` a fixed bit. */
  prefix: string;
  body: string;
}

const PATTERNS: Pattern[] = [
  { min: 0, prefix: '01', body: 'xx' },
  { min: 4, prefix: '100', body: 'xx' },
  { min: 8, prefix: '101', body: 'xxx' },
  { min: 16, prefix: '110', body: 'xx0x1xxx' },
  { min: 80, prefix: '1110', body: 'xxx0xxx0x1xxx' },
  { min: 1104, prefix: '11110', body: 'xxxxx0xxx0x1xxx' },
  { min: 5200, prefix: '111110', body: `${'x'.repeat(19)}0xxxxxx0xxx0x1xxx` },
  {
    min: 4294972496,
    prefix: '111111',
    body: `${'x'.repeat(14)}0${'x'.repeat(21)}0xxxxxx0xxx0x1xxx`
  },
  { min: -8, prefix: '00111', body: 'xxx' },
  { min: -72, prefix: '0010', body: 'xx0x1xxx' },
  { min: -4168, prefix: '000110', body: 'xxxxx0xxx0x1xxx' },
  { min: -4294971464, prefix: '000101', body: `${'x'.repeat(19)}0xxxxxx0xxx0x1xxx` },
  {
    min: -281479271682120,
    prefix: '000100',
    body: `${'x'.repeat(14)}0${'x'.repeat(21)}0xxxxxx0xxx0x1xxx`
  }
];

/** The path for a `hierarchyid` value, as SQL Server's `.ToString()` writes it; undefined when it can't. */
export function hierarchyIdToText(bytes: Buffer): string | undefined {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  let at = 0;
  let path = '/';
  while (at < bits.length && bits.indexOf('1', at) !== -1) {
    const pattern = PATTERNS.find(p => bits.startsWith(p.prefix, at));
    if (!pattern || at + pattern.prefix.length + pattern.body.length + 1 > bits.length)
      return undefined;
    at += pattern.prefix.length;
    let offset = 0;
    for (const expected of pattern.body) {
      const bit = bits[at++];
      if (expected === 'x') offset = offset * 2 + Number(bit);
      else if (bit !== expected) return undefined;
    }
    const endsLevel = bits[at++] === '1';
    const label = pattern.min + offset - (endsLevel ? 0 : 1);
    path += `${label}${endsLevel ? '/' : '.'}`;
  }
  return path.endsWith('.') ? undefined : path;
}
