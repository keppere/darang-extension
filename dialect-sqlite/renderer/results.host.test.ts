import { expect, it } from 'vitest';
import { sqliteResultsUi } from './results';

it('writes an infinite REAL in an INSERT as a number SQLite reads as one', () => {
  const literal = (value: unknown) =>
    sqliteResultsUi.insertScript.literal(value, 'REAL', () => String(value));
  expect(literal(Infinity)).toBe('9e999');
  expect(literal(-Infinity)).toBe('-9e999');
  expect(literal(1.5)).toBeNull();
});
