import { describe, expect, it } from 'vitest';
import { randomText, seeded } from './testing/randomCollection';
import { readYaml, writeYaml } from './yamlText';

const reread = (record: Record<string, unknown>) => {
  const result = readYaml(writeYaml(record));
  if (!result.ok) throw new Error(result.problem);
  return result.record;
};

describe('writing', () => {
  it('writes keys in one order, a body as a block and a newline at the end', () => {
    const text = writeYaml({
      zeta: 1,
      alpha: true,
      request: {
        url: 'https://a.test',
        method: 'POST',
        body: { text: '{\n  "a": 1\n}', kind: 'json' }
      },
      id: 'r',
      kind: 'request'
    });
    expect(text).toBe(
      [
        'kind: request',
        'id: r',
        'request:',
        '  method: POST',
        '  url: https://a.test',
        '  body:',
        '    kind: json',
        '    text: |-',
        '      {',
        '        "a": 1',
        '      }',
        'alpha: true',
        'zeta: 1',
        ''
      ].join('\n')
    );
  });

  it.each([
    '  leading',
    'trailing  ',
    '\ttab',
    'a\r\nb\r\n',
    `${'x'.repeat(50)}\r\n \n#`,
    'a\rb',
    '---',
    '---\na: 1\n---\n',
    '\n',
    '\n\n\n',
    '  \n  ',
    'a\n   ',
    'a\n\n',
    '\n  indented first',
    '\ttab\n  two',
    '<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs',
    '# no comment',
    'a: b',
    'a #b',
    '- a',
    'null',
    'yes',
    '010',
    '1.10',
    '0x1F',
    '~',
    '',
    ' ',
    '👩‍👩‍👧 emoji\nand 日本',
    '\ud800 alone',
    '\ufeffbom\nx',
    'line\u2028separator\u0085next\nx',
    '\0nul',
    '%YAML 1.2',
    '...',
    '&anchor *alias !tag',
    `${'long '.repeat(5000)}\n${'x'.repeat(20000)}`
  ])('keeps the text %j', text => {
    expect(reread({ text, list: [text, { text }] })).toEqual({ text, list: [text, { text }] });
  });

  it('keeps any text and any key', () => {
    const random = seeded(7);
    for (let round = 0; round < 1500; round++) {
      const text = randomText(random);
      const key = `${randomText(random).slice(0, 30)}k`;
      const record = { text, deep: { [key]: [text] } };
      expect(reread(record)).toEqual(record);
    }
  });

  it('keeps every arrangement of a few spaces, tabs and lines', () => {
    const texts = [''];
    for (let at = 0; at < texts.length && texts[at].length < 6; at++) {
      for (const piece of [' ', '\t', '\n', 'a']) texts.push(texts[at] + piece);
    }
    expect(reread({ texts, deep: { texts } })).toEqual({ texts, deep: { texts } });
  });

  it('writes characters nobody sees as escapes', () => {
    expect(writeYaml({ a: '\u2028\ufeff\u0085\r' })).toBe('a: "\\u2028\\ufeff\\u0085\\r"\n');
  });

  it('keeps numbers, and values of no known shape', () => {
    const record = { a: 0.1, b: 1e21, c: -5, d: null, e: [], f: {}, g: [[1, [true]]], h: 1e-7 };
    expect(reread(record)).toEqual(record);
  });
});

describe('reading what someone else wrote', () => {
  const problemOf = (text: string) => {
    const result = readYaml(text);
    return result.ok ? undefined : result.problem;
  };

  it.each([
    ['a: 1\nb: 2\na: 3\n', 'has "a" twice (line 3)'],
    ['a: &x 1\nb: *x\n', 'uses a YAML alias, which is not supported (line 2)'],
    ['a: !!binary aGk=\n', 'uses a YAML tag, which is not supported (line 1)'],
    ['a: "open\n', 'is not valid YAML'],
    ['- a\n', 'does not hold a list'],
    ['', 'does not hold a list'],
    ['a: 1\n---\nb: 2\n', 'several documents'],
    ['__proto__: 1\n', 'has the key "__proto__"'],
    [`a: ${'['.repeat(5000)}`, 'nested too deeply'],
    ['a: 1\n<<<<<<< HEAD\nb: 1\n=======\nb: 2\n>>>>>>> x\n', 'merge conflict marker in line 2']
  ])('says what is wrong with %j', (text, problem) => {
    expect(problemOf(text)).toContain(problem);
  });

  it('reads line ends of Windows as its own, and unquoted numbers as they are written', () => {
    expect(readYaml('\ufeffa: |\r\n  x\r\n  y\r\nb: 1.10\r\nc: 5\r\n')).toEqual({
      ok: true,
      record: { a: 'x\ny\n', b: '1.10', c: 5 }
    });
  });
});
