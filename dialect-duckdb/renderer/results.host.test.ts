import { expect, it } from 'vitest';
import { duckdbResultsUi } from './results';

it('writes a map of a grid script as a map, and leaves other values to the host', () => {
  const { literal } = duckdbResultsUi.insertScript;
  const text = () => '';
  expect(literal({ k: 1 }, 'MAP(VARCHAR, INTEGER)', text)).toBe(
    `CAST(CAST('{"k":1}' AS JSON) AS MAP(VARCHAR, INTEGER))`
  );
  expect(literal('0100-01-01 (BC)', 'DATE', text)).toBeNull();
});
