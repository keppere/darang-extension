import { describe, expect, it } from 'vitest';
import { valueForMapping } from './ElasticsearchAdapter.dml';

// 1.6.0 UAT R-5: the grid sends a new document's cells as text.
describe('valueForMapping', () => {
  it.each([
    ['20', 'integer', 20],
    [' -3.5 ', 'double', -3.5],
    ['1e3', 'float', 1000],
    ['9007199254740993', 'long', '9007199254740993'],
    ['12abc', 'integer', '12abc'],
    ['', 'integer', ''],
    ['true', 'boolean', true],
    ['false', 'boolean', false],
    ['yes', 'boolean', 'yes'],
    ['20', 'keyword', '20'],
    ['20', undefined, '20'],
    [20, 'integer', 20]
  ])('reads %j as %s', (value, type, expected) => {
    expect(valueForMapping(value, type)).toEqual(expected);
  });
});
