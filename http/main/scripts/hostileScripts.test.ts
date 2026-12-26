import { describe, expect, it } from 'vitest';
import { scriptGlobalsOf } from '@ext/http/shared/scripts/scriptApi';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { afterReply, before, inputOf, logged, runner } from './testing/runScript';

const reply = (text: string) => ({
  reply: { status: 200, statusText: '', headers: [], timeMs: 1, body: { text } }
});

describe('memory and depth', () => {
  it.each([
    ['typed arrays', 'const a = []; for (;;) a.push(new Uint8Array(8e6))'],
    ['strings', "const a = []; for (let i = 0; ; i++) a.push('x'.repeat(4e6) + i)"],
    ['one array', 'new Array(1e8).fill(1)'],
    [
      'bytes of the host',
      "const t = 'x'.repeat(1.6e7), a = []; for (;;) a.push(new TextEncoder().encode(t))"
    ]
  ])('stops a script that fills it with %s', async (_, code) => {
    const outcome = await before(code);
    expect(outcome.status === 'failed' && outcome.message).toContain('64 MB of memory');
  });

  it('stops one that fills it with small things', async () => {
    const outcome = await before('const a = []; for (;;) a.push({})');
    expect(outcome.status === 'failed' && outcome.message).toMatch(/64 MB of memory|ran for more/);
    expect(await before("let s = 'x'; for (;;) s += s")).toMatchObject({ status: 'failed' });
  });

  it('has room for the longest body there is', async () => {
    const text = '€'.repeat(SCRIPT_LIMITS.body);
    expect(await logged('console.log(response.text().length)', reply(text))).toEqual(['5000000']);
  });

  it.each([
    ['calls', 'const f = () => f(); f()'],
    ['a toString', "const o = { toString() { return '' + o } }; '' + o"],
    ['a getter', 'const o = { get a() { return this.a } }; o.a'],
    ['JSON that is read', "JSON.parse('['.repeat(1e6))"],
    ['JSON that is written', 'let a = []; for (let i = 0; i < 1e5; i++) a = [a]; console.log(a)'],
    ['code', "eval('('.repeat(1e5) + '1' + ')'.repeat(1e5))"],
    ['proxies', 'let p = {}; for (let i = 0; i < 1e5; i++) p = new Proxy(p, {}); p.x']
  ])('stops %s that are too deep', async (_, code) => {
    expect(await before(code)).toMatchObject({
      status: 'failed',
      message: 'The script or the data it reads is nested too deeply.'
    });
    // The interpreter after a broken one works.
    expect(await logged('console.log(1)')).toEqual(['1']);
  });

  it('stops at a reply that is nested too deeply', async () => {
    const text = '['.repeat(1e6);
    const outcome = await afterReply('response.json()', reply(text));
    expect(outcome.status === 'failed' && outcome.message).toContain('nested too deeply');
  });

  it('says that a reply is too much for it, not that it is no JSON', async () => {
    const text = `[${'0,'.repeat(2_400_000)}0]`;
    const outcome = await afterReply(
      'const all = []; for (;;) all.push(response.json())',
      reply(text)
    );
    expect(outcome.status === 'failed' && outcome.message).toMatch(/memory/);
    expect(outcome.status === 'failed' && outcome.message).not.toContain('JSON');
  });

  it('logs an object that has no text', async () => {
    const code = 'const o = Object.create(null); o.self = o; console.log(o)';
    expect(await logged(code)).toEqual(['[object]']);
  });

  it('says what is wrong with an encoding that is no text', async () => {
    for (const encoding of ['null', '{}', 'new ArrayBuffer(9)']) {
      expect(await before(`hash('SHA-256', 'a', ${encoding})`)).toMatchObject({
        status: 'failed',
        message: expect.stringContaining('The encoding')
      });
    }
  });

  it('lets a script catch its own endless recursion', async () => {
    expect(
      await logged("const f = () => f(); try { f() } catch (error) { console.log('caught') }")
    ).toEqual(['caught']);
  });
});

describe('output', () => {
  it('keeps a part of a long log, and says that there was more', async () => {
    const many = await before("for (let i = 0; i < 5000; i++) console.log('x')");
    expect(many.logs).toHaveLength(SCRIPT_LIMITS.logs);
    expect(many.logs.at(-1)).toEqual({
      level: 'warn',
      text: 'The script logged more than is kept.'
    });
    const long = await before("for (let i = 0; i < 100; i++) console.log('y'.repeat(1e5))");
    expect(long.logs[0].text).toHaveLength(SCRIPT_LIMITS.logText);
    const length = long.logs.reduce((sum, log) => sum + log.text.length, 0);
    expect(length).toBeLessThan(SCRIPT_LIMITS.allLogText + 100);
    expect(long.logs.at(-1)?.level).toBe('warn');
  });

  it('refuses more checks than it keeps, and cuts their texts', async () => {
    const outcome = await afterReply(
      "for (;;) check('n'.repeat(1e4), () => { throw 'm'.repeat(1e4) })"
    );
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(outcome.checks).toHaveLength(SCRIPT_LIMITS.checks);
    expect(outcome.checks[0].name).toHaveLength(SCRIPT_LIMITS.checkName);
    expect(outcome.checks[0].message).toHaveLength(SCRIPT_LIMITS.checkMessage);
  });

  it('refuses more headers than it keeps', async () => {
    expect(await before('for (let i = 0; ; i++) request.headers.set(`h${i}`, i)')).toMatchObject({
      message: 'A script changes at most 200 headers.'
    });
  });
});

/** Every function a script can reach from its globals, by path. */
const WALK = `
  const seen = new Set();
  const paths = [];
  const queue = [['', globalThis]];
  while (queue.length > 0) {
    const [path, value] = queue.shift();
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) continue;
    seen.add(value);
    paths.push(path);
    queue.push([path + '.[[proto]]', Object.getPrototypeOf(value)]);
    for (const key of Reflect.ownKeys(value)) {
      const { value: held, get, set } = Object.getOwnPropertyDescriptor(value, key);
      const name = path + '.' + String(key);
      queue.push([name, held], [name + ':get', get], [name + ':set', set]);
    }
  }
`;

describe('what a script can reach', () => {
  it('has these globals and no other', async () => {
    const [names] = await logged('console.log(Object.getOwnPropertyNames(globalThis).sort())');
    const language =
      'AggregateError Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean DataView Date ' +
      'Error EvalError FinalizationRegistry Float16Array Float32Array Float64Array Function Infinity Int16Array ' +
      'Int32Array Int8Array InternalError Iterator JSON Map Math NaN Number Object Promise Proxy ' +
      'RangeError ReferenceError Reflect RegExp Set String Symbol SyntaxError TypeError ' +
      'URIError Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet ' +
      'decodeURI decodeURIComponent encodeURI encodeURIComponent escape eval globalThis ' +
      'isFinite isNaN parseFloat parseInt undefined unescape';
    const own = scriptGlobalsOf('after').map(({ name }) => name);
    expect(JSON.parse(names)).toEqual([...language.split(' '), ...own].sort());
  });

  it('finds nothing of ours behind them but the API', async () => {
    const own = scriptGlobalsOf('after').map(({ name }) => name);
    const [found] = await logged(
      `${WALK} const own = ${JSON.stringify(own)};
       console.log(paths.filter(path => own.includes(path.split('.')[1])))`
    );
    expect(JSON.parse(found)).toMatchInlineSnapshot(`
      [
        ".request",
        ".response",
        ".check",
        ".variables",
        ".run",
        ".console",
        ".hash",
        ".hmac",
        ".btoa",
        ".atob",
        ".crypto",
        ".TextEncoder",
        ".TextDecoder",
        ".request.headers",
        ".request.method:get",
        ".request.url:get",
        ".request.body:get",
        ".response.headers",
        ".response.text",
        ".response.json",
        ".check.prototype",
        ".variables.get",
        ".variables.has",
        ".variables.set",
        ".variables.remove",
        ".run.row",
        ".console.log",
        ".console.info",
        ".console.warn",
        ".console.error",
        ".hash.prototype",
        ".hmac.prototype",
        ".crypto.randomUUID",
        ".crypto.getRandomValues",
        ".TextEncoder.prototype",
        ".TextDecoder.prototype",
        ".request.headers.get",
        ".request.headers.getAll",
        ".response.headers.get",
        ".response.headers.getAll",
        ".TextEncoder.prototype.encoding:get",
        ".TextEncoder.prototype.encode",
        ".TextDecoder.prototype.encoding:get",
        ".TextDecoder.prototype.decode",
      ]
    `);
  });

  it.each([
    "[].constructor.constructor('return typeof process + typeof require + typeof fetch + typeof setTimeout')()",
    "(0, eval)('typeof process + typeof require + typeof fetch + typeof setTimeout')",
    "variables.get.constructor('return typeof process + typeof require + typeof fetch + typeof setTimeout')()"
  ])('gets no further with %s', async code => {
    expect(await logged(`console.log(${code})`)).toEqual(['undefined'.repeat(4)]);
  });

  it('changes its own prototypes and nothing of ours', async () => {
    const outcome = await afterReply(`
      Object.defineProperty(Object.prototype, 'then', { get() { return undefined }, configurable: true });
      Array.prototype.toJSON = function () { return 'tampered' };
      Object.prototype.toJSON = function () { return { status: 'tampered' } };
      String.prototype.toJSON = () => { throw new Error('no') };
      Object.prototype.kind = 'set';
      Object.prototype.value = 'planted';
      Object.prototype.secretNames = [];
      Object.prototype[0] = 'planted';
      JSON.parse = JSON.stringify = () => 'replaced';
      Promise.prototype.then = () => 'replaced';
      Map.prototype.get = () => 'replaced';
      String = Number = () => 'replaced';
      variables.set('a', 'b');
      check('still counted', true);
      check('still fails', false);
      console.log(variables.get('a'), response.text());
    `);
    expect(outcome).toEqual({
      status: 'ok',
      variables: [{ kind: 'set', name: 'a', value: 'b' }],
      request: { headers: [] },
      checks: [
        { name: 'still counted', passed: true, message: '' },
        { name: 'still fails', passed: false, message: '' }
      ],
      logs: [{ level: 'log', text: 'b {"id":7}' }]
    });
    expect(({} as Record<string, unknown>).kind).toBeUndefined();
  });

  it('runs no code of the script when it takes a value', async () => {
    expect(
      await logged(`
        const trap = new Proxy({}, { get() { console.log('ran') }, getPrototypeOf() { console.log('ran') } });
        const odd = { [Symbol.toPrimitive]() { console.log('ran'); return 'x' } };
        for (const value of [trap, odd]) {
          for (const act of [
            () => variables.set('a', value),
            () => variables.get(value),
            () => response.headers.get(value),
            () => btoa(value)
          ]) try { act(); console.log('taken') } catch {}
        }
        console.log('end');
      `)
    ).toEqual(['end']);
  });
});

describe('one script after another', () => {
  it('leaves nothing behind', async () => {
    await before(
      "globalThis.left = 1; Object.prototype.left = 1; Array.prototype.map = null; variables.set('left', 1)"
    );
    expect(
      await logged("console.log(typeof left, {}.left, typeof [].map, variables.get('left'))")
    ).toEqual(['undefined undefined function undefined']);
  });

  it('runs hundreds of them', async () => {
    for (let index = 0; index < 300; index++) {
      const outcome = await runner(inputOf('before', `variables.set('n', ${index})`));
      expect(outcome).toMatchObject({ variables: [{ value: String(index) }] });
    }
  });
});
