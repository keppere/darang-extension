import { describe, expect, it } from 'vitest';
import { chartableFields } from './chartableFields';

const names = (columns: string[], rows: Record<string, unknown>[]) =>
  chartableFields(
    columns.map(name => ({ name })),
    rows
  ).map(field => field.name);

describe('chartableFields', () => {
  it('leaves out a name that is the same in every row when another one tells them apart', () => {
    const rows = [
      { country: 'UK', shop: 'Leeds', cups: 1 },
      { country: 'UK', shop: 'York', cups: 1 }
    ];
    expect(names(['country', 'shop', 'cups'], rows)).toEqual(['shop', 'cups']);
    expect(names(['country', 'cups'], rows)).toEqual(['country', 'cups']);
    expect(names(['country', 'shop', 'cups'], rows.slice(0, 1))).toEqual([
      'country',
      'shop',
      'cups'
    ]);
  });

  it('takes a number that comes as text for a number', () => {
    const equal = [
      { shop: 'Leeds', total: '10.00' },
      { shop: 'York', total: '10.00' }
    ];
    expect(names(['shop', 'total'], equal)).toEqual(['shop', 'total']);
    const oneShop = [
      { shop: 'Leeds', total: '10.00' },
      { shop: 'Leeds', total: '12.50' }
    ];
    expect(names(['shop', 'total'], oneShop)).toEqual(['shop', 'total']);
  });

  it('leaves out the raw key only beside a text for each', () => {
    const keys = (texts: (string | null)[]) =>
      names(
        ['key_as_string', 'key'],
        texts.map((text, i) => ({ key_as_string: text, key: i }))
      );
    expect(keys(['May', 'June'])).toEqual(['key_as_string']);
    expect(keys([null, null])).toEqual(['key_as_string', 'key']);
    expect(keys(['2026', '2026'])).toEqual(['key_as_string', 'key']);
    expect(keys(['May'])).toEqual(['key_as_string', 'key']);
  });

  it('keeps the name when the other one has gaps', () => {
    const rows = [
      { shop: 'Leeds', note: 'first', cups: 1 },
      { shop: 'Leeds', note: null, cups: 2 }
    ];
    expect(names(['shop', 'note', 'cups'], rows)).toEqual(['shop', 'note', 'cups']);
  });

  it('keeps columns without any value, and all of an empty result', () => {
    const rows = [
      { shop: 'Leeds', note: null },
      { shop: 'York', note: null }
    ];
    expect(names(['shop', 'note'], rows)).toEqual(['shop', 'note']);
    expect(names(['shop'], [])).toEqual(['shop']);
  });
});
