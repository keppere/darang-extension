import { describe, expect, it } from 'vitest';
import { statementAt, statementRanges } from './statementRanges';

const textsOf = (text: string) =>
  statementRanges(text).map(({ start, end }) => text.slice(start, end));

/** The statement at the `|` of the text. */
function atCursor(marked: string): string | undefined {
  const offset = marked.indexOf('|');
  const text = marked.replace('|', '');
  const range = statementAt(text, offset);
  return range && text.slice(range.start, range.end);
}

describe('statementRanges', () => {
  it('uses the parser when the text is right', () => {
    expect(textsOf('db.a.find();\n// note\ndb.b.find({\n  x: 1\n})')).toEqual([
      'db.a.find();',
      'db.b.find({\n  x: 1\n})'
    ]);
  });

  it('keeps the finished statements apart from one with a mistake', () => {
    expect(textsOf('db.a.find({ x: })\ndb.b.find()\ndb.c.count(;')).toEqual([
      'db.a.find({ x: })',
      'db.b.find()',
      'db.c.count(;'
    ]);
  });

  it('goes on after a string without its end', () => {
    expect(textsOf('db.a.find({ x: "open })\ndb.b.find()')).toEqual([
      'db.a.find({ x: "open })',
      'db.b.find()'
    ]);
  });

  it('does not end a statement at a semicolon in a string', () => {
    expect(textsOf('db.a.find({ x: ";" }) oops; db.b.find()')).toEqual([
      'db.a.find({ x: ";" }) oops;',
      'db.b.find()'
    ]);
  });

  it('finds none in text without one', () => {
    expect(textsOf('  // nothing here\n')).toEqual([]);
  });
});

describe('statementAt', () => {
  it.each([
    ['db.a.fi|nd(); db.b.find()', 'db.a.find();'],
    ['db.a.find(); db.b.fi|nd()', 'db.b.find()'],
    ['db.a.find()|\ndb.b.find()', 'db.a.find()'],
    ['|  db.a.find()\ndb.b.find()', 'db.a.find()'],
    ['db.a.find()\n\n|\ndb.b.find()', 'db.a.find()'],
    ['// first|\ndb.a.find()', 'db.a.find()'],
    ['|', undefined]
  ])('for %j is %j', (marked, expected) => {
    expect(atCursor(marked)).toBe(expected);
  });
});
