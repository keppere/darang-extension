import { describe, expect, it } from 'vitest';
import { maskMarked } from './markedText';
import {
  baseUrlNames,
  createVariableScope,
  fillJson,
  fillText,
  hasLiteralText,
  parseTemplate,
  type FillProblem,
  type VariableSources
} from './variables';

const fields = (values: Record<string, string>) =>
  Object.entries(values).map(([name, value]) => ({ id: name, name, value }));
interface Values {
  run?: Record<string, string | undefined>;
  secrets?: Record<string, string>;
  environment?: Record<string, string>;
  collection?: Record<string, string>;
  baseUrl?: string;
  builtIns?: VariableSources['builtIns'];
}
const scope = (values: Values) =>
  createVariableScope({
    run: new Map(Object.entries(values.run ?? {})),
    environment: {
      baseUrl: values.baseUrl ?? '',
      variables: fields(values.environment ?? {}),
      secrets: fields(values.secrets ?? {})
    },
    collection: { variables: fields(values.collection ?? {}) },
    builtIns: values.builtIns
  });
function fill(template: string, values: Values) {
  const filled = fillText(template, scope(values));
  if (!filled.ok) throw new Error(JSON.stringify(filled.problems));
  return filled.value;
}
function problems(template: string, values: Values): FillProblem[] {
  const filled = fillText(template, scope(values));
  return filled.ok ? [] : filled.problems;
}

describe('templates', () => {
  it('finds names between braces, and leaves other braces alone', () => {
    expect(parseTemplate('{{{ a }}}')).toEqual([
      { kind: 'text', text: '{' },
      { kind: 'variable', name: 'a' },
      { kind: 'text', text: '}' }
    ]);
    expect(parseTemplate('{{}} {{ }} {{a\n}} {"b":{"c":1}}').every(p => p.kind === 'text')).toBe(
      true
    );
    expect([hasLiteralText(' {{a}} {{b}}'), hasLiteralText('x{{a}}')]).toEqual([false, true]);
  });

  it('reads a long run of braces quickly', () => {
    const started = performance.now();
    parseTemplate(`${'{'.repeat(1_000_000)}}}`);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('where a value comes from', () => {
  it('prefers the run, then the environment, then the collection', () => {
    const values = {
      run: { a: 'run' },
      environment: { a: 'env', b: 'env' },
      collection: { a: 'coll', b: 'coll', c: 'coll' }
    };
    expect(fill('{{a}} {{b}} {{c}}', values).text).toBe('run env coll');
  });

  it('gives a name nothing where the row has no value for it', () => {
    const values = {
      run: { a: undefined, key: undefined },
      environment: { a: 'env' },
      secrets: { key: 's' }
    };
    expect(problems('{{a}}', values)).toMatchObject([{ kind: 'unknown-variable', name: 'a' }]);
    expect(fill('{{key}}', values).text).toBe('s');
  });

  it('never lets a row, a reply or a collection stand in for a secret', () => {
    const values = {
      secrets: { token: 's3cret' },
      run: { token: 'row' },
      environment: { token: 'env' },
      collection: { token: 'coll' }
    };
    const filled = fill('{{token}}', values);
    expect([filled.text, maskMarked(filled)]).toEqual(['s3cret', '••••']);
  });

  it('does not look for variables in a value from a reply, or in a secret', () => {
    const values = { secrets: { token: 'a{{b}}c' }, run: { reply: '{{token}}' } };
    expect(fill('{{reply}}|{{token}}', values).text).toBe('{{token}}|a{{b}}c');
  });

  it('has built-in values that nothing replaces', () => {
    const builtIns = {
      uuid: () => 'id',
      now: () => new Date('2026-01-02T03:04:05.678Z'),
      randomInt: () => 7
    };
    const template = '{{$uuid}} {{$timestamp}} {{$isoTimestamp}} {{$randomInt}}';
    expect(fill(template, { builtIns, run: { $uuid: 'x' } }).text).toBe(
      'id 1767323045 2026-01-02T03:04:05.678Z 7'
    );
    expect(problems('{{$other}}', { environment: { $other: 'x' } })).toEqual([
      { kind: 'unknown-variable', name: '$other' }
    ]);
    expect(fill('{{$uuid}}', {}).text).toMatch(/^[\da-f-]{36}$/);
  });

  it('skips a variable that is off, and offers the base URL without its last slash', () => {
    const off = createVariableScope({
      environment: {
        baseUrl: 'https://a.test/',
        secrets: [],
        variables: [{ id: '1', name: 'a', value: 'x', enabled: false }]
      }
    });
    expect(off('a')).toBeUndefined();
    expect(off('baseUrl')?.value).toBe('https://a.test');
  });
});

describe('the base URL', () => {
  const others: Values = { run: { baseUrl: 'run' }, environment: { baseUrl: 'env' } };
  const collection = { baseUrl: 'https://coll.test' };

  it('is the one of the environment, whatever else has its name', () => {
    const values = { ...others, collection, baseUrl: 'https://a.test/' };
    expect(fill('{{baseUrl}}', values).text).toBe('https://a.test');
  });

  it('may come from the collection when the environment has none, but never from a run', () => {
    expect(fill('{{baseUrl}}', { ...others, collection }).text).toBe('https://coll.test');
    expect(problems('{{baseUrl}}', others)).toEqual([
      { kind: 'unknown-variable', name: 'baseUrl' }
    ]);
  });
});

it('takes the names of the base URL that is used, also when the one of the environment is only a slash', () => {
  const variables = [{ id: 'v', name: 'baseUrl', value: 'https://{{tenant}}.test' }];
  const environment = { baseUrl: ' / ', variables: [] };
  expect([...baseUrlNames({ environment, collection: { variables } })]).toEqual([
    'baseUrl',
    'tenant'
  ]);
});

describe('nested values', () => {
  it('keeps the mark on a secret inside a variable of the collection', () => {
    const filled = fill('t={{outer}}', {
      secrets: { token: 's3cret' },
      environment: { inner: '<{{token}}>' },
      collection: { outer: 'x{{inner}}' }
    });
    expect(filled.text).toBe('t=x<s3cret>');
    expect(filled.secrets).toEqual([{ start: 4, end: 10, names: ['token'] }]);
  });

  it('allows five levels, and names the loop or the chain that is too long', () => {
    const chain = { a: '{{b}}', b: '{{c}}', c: '{{d}}', d: '{{e}}', e: 'end' };
    expect(fill('{{a}}', { environment: chain }).text).toBe('end');
    expect(problems('{{z}}', { environment: { ...chain, z: '{{a}}' } })).toEqual([
      { kind: 'variable-too-deep', names: ['z', 'a', 'b', 'c', 'd', 'e'] }
    ]);
    expect(problems('{{x}}', { environment: { x: '{{a}}', a: '{{b}}', b: '{{a}}' } })).toEqual([
      { kind: 'variable-loop', names: ['a', 'b', 'a'] }
    ]);
  });

  it('reports each unknown name once', () => {
    expect(problems('{{a}} {{b}} {{a}} {{constructor}}', {})).toEqual(
      ['a', 'b', 'constructor'].map(name => ({ kind: 'unknown-variable', name }))
    );
  });

  it.each([['x'], ['']])('stops variables that multiply, also when they end in %j', leaf => {
    const collection: Record<string, string> = { v5: leaf };
    for (let level = 1; level < 5; level++) {
      collection[`v${level}`] = `{{v${level + 1}}}`.repeat(1000);
    }
    expect(problems('{{v1}}', { collection })).toEqual([{ kind: 'too-large' }]);
    const big = { a: 'x'.repeat(1_000_000), b: '{{a}}'.repeat(30) };
    expect(problems('{{b}}', { collection: big })).toEqual([{ kind: 'too-large' }]);
  });
});

describe('fillJson', () => {
  const json = (template: string, values: Values) => {
    const filled = fillJson(template, scope(values));
    if (!filled.ok) throw new Error(JSON.stringify(filled.problems));
    return filled.value;
  };
  const awkward = 'say "hi" \\ to\n\tAda';

  it('writes a value inside a string as JSON does', () => {
    const { text } = json('{"a \\"{{x}}":"{{x}} and {{y}}","b":"\\\\"}', {
      environment: { y: 'then {{x}}' },
      run: { x: awkward }
    });
    expect(JSON.parse(text)).toEqual({
      [`a "${awkward}`]: `${awkward} and then ${awkward}`,
      b: '\\'
    });
  });

  it('leaves a value outside a string as it is', () => {
    const { text } = json('{"n":{{n}},"list":{{list}},"s":"{{n}}"}', {
      run: { n: '9007199254740993', list: '["a","b"]' }
    });
    expect(text).toBe('{"n":9007199254740993,"list":["a","b"],"s":"9007199254740993"}');
  });

  it('escapes what goes into a string of a value that is JSON itself', () => {
    const { text } = json('{"body":{{payload}},"after":"{{x}}"}', {
      environment: { payload: '{"msg":"{{x}}","n":{{n}}}' },
      run: { x: awkward, n: '1' }
    });
    expect(JSON.parse(text)).toEqual({ body: { msg: awkward, n: 1 }, after: awkward });
  });

  it('keeps a secret marked in the form it is written in', () => {
    const filled = json('{"key":"{{key}}"}', { secrets: { key: 'a"b' } });
    expect(filled.text).toBe('{"key":"a\\"b"}');
    expect(maskMarked(filled)).toBe('{"key":"••••"}');
  });
});

describe('the values of a request itself', () => {
  const sources: VariableSources = {
    environment: {
      baseUrl: 'https://a.test',
      variables: fields({ host: 'env', limit: '1' }),
      secrets: fields({ key: 'hidden-value' })
    },
    collection: { variables: fields({ limit: '2', only: 'collection' }) }
  };
  const read = (template: string, more: VariableSources) => {
    const filled = fillText(template, createVariableScope({ ...sources, ...more }));
    if (!filled.ok) throw new Error(JSON.stringify(filled.problems));
    return filled.value;
  };

  it('win over the environment, the collection and captured values, `baseUrl` too', () => {
    const values = fields({ limit: '9', only: 'mine', baseUrl: 'https://b.test/' });
    const captured = new Map([['limit', 'captured']]);
    expect(read('{{baseUrl}}/{{only}}/{{limit}}/{{host}}', { values, captured }).text).toBe(
      'https://b.test/mine/9/env'
    );
  });

  it('lose to the row of a run and to a script of the same send', () => {
    const values = fields({ limit: '9', only: 'mine' });
    const run = new Map([['limit', 'row']]);
    const scripted = new Map([['only', 'scripted']]);
    expect(read('{{limit}} {{only}}', { values, run, scripted }).text).toBe('row scripted');
  });

  it('stay marked when they refer to a secret, also under its name', () => {
    const values = fields({ shown: '{{key}}' });
    expect(maskMarked(read('{{shown}}', { values }))).not.toContain('hidden-value');
    expect(read('{{key}}', { values: fields({ key: '{{limit}}' }) }).text).toBe('1');
  });

  it('say which names their own base URL is made of', () => {
    const values = fields({ baseUrl: 'https://{{only}}.test' });
    expect(baseUrlNames({ ...sources, values })).toEqual(new Set(['baseUrl', 'only']));
  });
});
