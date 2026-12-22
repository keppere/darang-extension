import { describe, expect, it } from 'vitest';
import { bracketed, escapeStringLiteral, matchesColumn } from './mssqlDdl';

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
