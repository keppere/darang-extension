import { expect, it } from 'vitest';
import { gridOfRows } from './gridOfRows';

it('gives the grid a field per column, and leaves a missing key out of its row', () => {
  const { fields, rows } = gridOfRows({
    columns: ['id', 'constructor', '__proto__'],
    rows: [
      ['1', '"x"', 'true'],
      ['"a"', undefined, undefined]
    ],
    rowCount: 2,
    columnCount: 3
  });
  expect(fields.map(({ name, type, isMixed }) => [name, type, isMixed])).toEqual([
    ['id', 'number | text', true],
    ['constructor', 'text', false],
    ['__proto__', 'boolean', false]
  ]);
  expect(rows[0]['__proto__']).toBe(true);
  expect(rows[1]['constructor']).toBeUndefined();
  expect(Object.keys(rows[1])).toEqual(['id']);
});
