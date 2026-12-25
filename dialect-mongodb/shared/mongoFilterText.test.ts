import { describe, expect, it } from 'vitest';
import { problemExcerpt, readObjectText, readValueText } from './mongoFilterText';
import { shellText } from './mongoShellText';

describe('readValueText', () => {
  it('reads one value of any type, and nothing after it', () => {
    const texts = ['5', '-5', '[1, 2]', '"a"', 'null', '{ a: 1 }'];
    const values = texts.map(text => {
      const result = readValueText(text);
      return result.ok ? shellText(result.value) : result.error.message;
    });
    expect(values).toEqual(texts);
    expect(readValueText('5 6')).toMatchObject({
      ok: false,
      error: { message: 'Nothing can follow the value', column: 3 }
    });
  });
});

function read(text: string): string | undefined {
  const result = readObjectText(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.object && shellText(result.object);
}

function problem(text: string) {
  const result = readObjectText(text);
  if (result.ok) throw new Error('expected a problem');
  return result.problem;
}

describe('readObjectText', () => {
  it('reads one object in shell syntax', () => {
    expect(read('{ status: "open", total: { $gt: 5 } }')).toBe(
      '{ status: "open", total: { $gt: 5 } }'
    );
    expect(
      read(' { _id: ObjectId("65f0c1a2b3c4d5e6f7a8b9c0"), n: NumberLong("9") } // mine\n')
    ).toBe('{ _id: ObjectId("65f0c1a2b3c4d5e6f7a8b9c0"), n: NumberLong("9") }');
    expect(read('{\n  "a.b": /x/i,\n  "__proto__": null\n}')).toBe(
      '{ "a.b": /x/i, "__proto__": null }'
    );
  });

  it('takes blank text for no object', () => {
    expect(readObjectText(' \n ')).toEqual({ ok: true });
  });

  it('points at what is wrong', () => {
    expect(problem('{ a: foo }')).toMatchObject({ start: 5, end: 8, line: 1, column: 6 });
    expect(problem('{\n  a: 1,\n  b: }')).toMatchObject({ line: 3, column: 6 });
    expect(problem('{ a: 1')).toMatchObject({ start: 6, line: 1 });
  });

  it.each([
    ['[1]', 0],
    ['5', 0],
    ['{ a: 1 }.a', 0],
    ['{ a: 1 }, { b: 2 }', 0],
    ['{ a: 1 } { b: 2 }', 9],
    ['{ a: 1 }) || (1', 8],
    ['{ a: 1 };', 8]
  ])('refuses %s, which is not one object', (text, start) => {
    expect(problem(text).start).toBe(start);
  });

  it.each(['{ a: b() }', '{ a: `x` }', '{ ["a"]: 1 }', '{ a: 1 + 1 }', '{ get a() { return 1 } }'])(
    'never evaluates %s',
    text => {
      expect(readObjectText(text).ok).toBe(false);
    }
  );

  it('refuses text nested too deeply instead of failing', () => {
    expect(problem('{a:'.repeat(5000)).message).toContain('nested');
  });
});

describe('problemExcerpt', () => {
  const excerpt = (text: string) => problemExcerpt(text, problem(text));

  it('marks the fault on its own line', () => {
    expect(excerpt('{\n  a: foo,\n  b: 1\n}')).toEqual({
      before: '  a: ',
      fault: 'foo',
      after: ','
    });
  });

  it('marks a blank where the text ends too early', () => {
    expect(excerpt('{ a: 1')).toEqual({ before: '{ a: 1', fault: ' ', after: '' });
  });

  it('cuts a long line on both sides', () => {
    const { before, after } = excerpt(`{ ${'x'.repeat(100)}: foo, ${'y'.repeat(100)}: 1 }`);
    expect(before).toMatch(/^…x{38}: $/);
    expect(after).toMatch(/^, y{38}…$/);
  });
});
