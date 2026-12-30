import { describe, it, expect } from 'vitest';
import { filterLines, logCountText, nameColour, splitHighlight, splitMergedLine } from './logLines';

describe('splitMergedLine', () => {
  it('splits the pod from the text', () => {
    expect(splitMergedLine('web-1/app  GET /health 200')).toEqual({
      who: 'web-1/app',
      text: 'GET /health 200'
    });
    // Padding to the widest name is part of the prefix.
    expect(splitMergedLine('web-1      started')).toEqual({ who: 'web-1', text: 'started' });
  });

  it('leaves a line of the tool, or with no pod, whole', () => {
    expect(splitMergedLine('[darang] 30 logs match; showing the first 20.')).toEqual({
      text: '[darang] 30 logs match; showing the first 20.'
    });
    expect(splitMergedLine('plain')).toEqual({ text: 'plain' });
    expect(splitMergedLine('  indented')).toEqual({ text: '  indented' });
  });
});

describe('nameColour', () => {
  it('is the same for a name every time, and uses only the log tokens (never amber or red)', () => {
    expect(nameColour('web-1')).toBe(nameColour('web-1'));
    const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(nameColour));
    expect(seen.size).toBeGreaterThan(1);
    for (const c of seen) expect(c).toMatch(/^text-log-[1-5]$/);
  });
});

describe('filterLines', () => {
  it('needs every word, in any case', () => {
    const all = ['GET /a 200', 'GET /b 500', 'POST /a 500'];
    expect(filterLines(all, '')).toBe(all);
    expect(filterLines(all, 'get 500')).toEqual(['GET /b 500']);
    expect(filterLines(all, '  /A ')).toEqual(['GET /a 200', 'POST /a 500']);
    expect(filterLines(all, 'nope')).toEqual([]);
  });
});

describe('splitHighlight', () => {
  it('splits "error: Foo failed" with filter foo into text, mark, text', () => {
    expect(splitHighlight('error: Foo failed', 'foo')).toEqual([
      { text: 'error: ', match: false },
      { text: 'Foo', match: true },
      { text: ' failed', match: false }
    ]);
  });

  it('handles regex characters like a.c and [x without throwing or over-matching', () => {
    expect(splitHighlight('a.c and abc', 'a.c')).toEqual([
      { text: 'a.c', match: true },
      { text: ' and abc', match: false }
    ]);
    expect(splitHighlight('[x] and x', '[x')).toEqual([
      { text: '[x', match: true },
      { text: '] and x', match: false }
    ]);
  });

  it('highlights nothing with an empty filter', () => {
    expect(splitHighlight('error: Foo failed', '')).toEqual([
      { text: 'error: Foo failed', match: false }
    ]);
    expect(splitHighlight('error: Foo failed', '   ')).toEqual([
      { text: 'error: Foo failed', match: false }
    ]);
  });

  it('highlights each match when a line has several matches', () => {
    expect(splitHighlight('foo and FOO and foo', 'foo')).toEqual([
      { text: 'foo', match: true },
      { text: ' and ', match: false },
      { text: 'FOO', match: true },
      { text: ' and ', match: false },
      { text: 'foo', match: true }
    ]);
  });
});

describe('logCountText', () => {
  it('says how many lines there are, how many are drawn and that older ones are gone', () => {
    const count = (matched: number, kept: number, isFiltered = false) =>
      logCountText({ matched, kept, isFiltered });
    expect(count(12, 12)).toBe('12 lines');
    expect(count(3, 12, true)).toBe('3 of 12 lines');
    expect(count(2_500, 2_500)).toBe(
      '2,500 lines (showing the last 2,000, Copy and Save take all)'
    );
    expect(count(20_000, 20_000)).toBe(
      'The last 20,000 lines (showing the last 2,000, Copy and Save take all; older lines are not kept)'
    );
  });
});
