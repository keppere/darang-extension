import { describe, expect, it } from 'vitest';
import { nestedValueCast } from './duckdbNestedValue';

describe('nestedValueCast', () => {
  it('finds the key type of a MAP although a quote stands inside the other kind of quotes', () => {
    const cast = nestedValueCast(
      JSON.stringify([{ key: ['c'], value: 'x' }]),
      `MAP(ENUM('a"b', 'c')[], VARCHAR)`
    );
    expect(cast?.sql('?')).toContain(`ENUM('a"b', 'c')[]`);
    expect(cast?.sql('?')).toContain('map_from_entries');
  });
});
