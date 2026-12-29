import { describe, expect, it } from 'vitest';
import { bracketed, escapeStringLiteral, formatMssqlDefault, matchesColumn } from './mssqlDdl';

describe('formatMssqlDefault', () => {
  it.each([
    ["N'pending'", "(N'pending')"],
    ["n'it''s'", "(n'it''s')"],
    ["'pending'", "('pending')"],
    ["(N'open')", "(N'open')"],
    ['pending', "('pending')"],
    ["it's", "('it''s')"],
    ['N/A (none)', "('N/A (none)')"],
    ['getdate()', '(getdate())'],
    ['suser_sname()', '(suser_sname())'],
    ['convert(date, getdate())', '(convert(date, getdate()))'],
    ['NEXT VALUE FOR dbo.seq', '(NEXT VALUE FOR dbo.seq)'],
    ['0x00', '(0x00)'],
    ['-1.5', '(-1.5)']
  ])('writes %s as %s', (typed, expected) => {
    expect(formatMssqlDefault(typed)).toBe(expected);
  });
});

describe('T-SQL identifier and literal helpers', () => {
  it('doubles single quotes in a string literal', () => {
    expect(escapeStringLiteral("O'Brien")).toBe("O''Brien");
    expect(escapeStringLiteral('plain')).toBe('plain');
  });

  it('brackets a name and doubles a closing bracket', () => {
    expect(bracketed('orders')).toBe('[orders]');
    expect(bracketed('odd ]name')).toBe('[odd ]]name]');
  });

  it('finds a column in an expression, bracketed or as a word', () => {
    expect(matchesColumn('([price] > 0)', 'price')).toBe(true);
    expect(matchesColumn('price > 0', 'price')).toBe(true);
    expect(matchesColumn('(unit_price > 0)', 'price')).toBe(false);
  });
});
