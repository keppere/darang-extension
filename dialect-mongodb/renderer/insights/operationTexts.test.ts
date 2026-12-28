import { describe, expect, it } from 'vitest';
import { commandCell, identified, sourceText } from './operationTexts';

describe('the texts of an operation', () => {
  it('leave out what says nothing', () => {
    expect(commandCell('{}')).toBeUndefined();
    expect(commandCell('{ find: "a" }')).toBe('{ find: "a" }');
    expect(sourceText({ user: 'ada', client: '10.0.0.1:5' })).toBe('ada · 10.0.0.1:5');
    expect(sourceText({})).toBeUndefined();
  });

  it('shorten a long command', () => {
    expect(commandCell('x'.repeat(5_000))?.length).toBeLessThan(400);
  });
});

describe('identified', () => {
  it('keeps the name of a row when others are read before it, and tells equal ones apart', () => {
    const ids = (...names: string[]) => identified(names, name => name).map(({ id }) => id);
    expect(ids('a', 'b', 'a')).toEqual(['a#0', 'b#0', 'a#1']);
    expect(ids('new', 'a', 'b')).toContain('b#0');
  });
});
