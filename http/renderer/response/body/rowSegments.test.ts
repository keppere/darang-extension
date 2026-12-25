import { describe, expect, it } from 'vitest';
import type { BodyFormat } from '@ext/http/shared/bodyFormat';
import { rowSegments } from './rowSegments';

const tokens = (text: string, format: BodyFormat) =>
  rowSegments(text, format, []).flatMap(({ text, token }) => (token ? [[token, text]] : []));

describe('rowSegments', () => {
  it('colours JSON', () => {
    expect(tokens('  "a \\" b": [-1.5e3, true, "x: 1", null]', 'json')).toEqual([
      ['key', '"a \\" b"'],
      ['number', '-1.5e3'],
      ['word', 'true'],
      ['string', '"x: 1"'],
      ['word', 'null']
    ]);
    expect(tokens('"goes on 12', 'json')).toEqual([['string', '"goes on 12']]);
  });

  it('colours markup', () => {
    expect(tokens(`<a href="x>" id='1'>3 < 4 "no"</a><!-- <b> -->`, 'html')).toContainEqual([
      'comment',
      '<!-- <b> -->'
    ]);
    expect(tokens('<a id="1">"no"</a>', 'xml')).toEqual([
      ['tag', '<a'],
      ['key', 'id'],
      ['string', '"1"'],
      ['tag', '>'],
      ['tag', '</a'],
      ['tag', '>']
    ]);
  });

  it('marks what was found, across colours', () => {
    const marks = [
      { start: 1, end: 5, isCurrent: true },
      { start: 6, end: 99, isCurrent: false }
    ];
    const segments = rowSegments('"ab": 12', 'json', marks);
    expect(segments.map(({ text }) => text).join('')).toBe('"ab": 12');
    expect(segments.filter(({ mark }) => mark === 'current').map(({ text }) => text)).toEqual([
      'ab"',
      ':'
    ]);
    expect(segments.at(-1)).toEqual({ text: '12', token: 'number', mark: 'match' });
  });
});
