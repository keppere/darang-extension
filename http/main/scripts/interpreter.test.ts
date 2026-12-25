import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { scriptGlobalsOf } from '@ext/http/shared/scripts/scriptApi';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { afterReply, before, logged } from './testing/runScript';

const NOTHING = { headers: [] };
/** NUL, a lone surrogate, one outside the first plane, and what a script would have to escape. */
const ODD_TEXT = 'a\0b\ud800c😀"\\\n\u2028é';

describe('a script before a request', () => {
  it('reads the request and says only what it changed', async () => {
    expect(await before('request.method; request.url; request.body')).toEqual({
      status: 'ok',
      variables: [],
      request: NOTHING,
      checks: [],
      logs: []
    });
    const outcome = await before(`
      console.log(request.method, request.url, request.body, request.headers.get('ACCEPT'));
      request.method = 'PUT';
      request.url += '?page=' + 2;
      request.body = JSON.stringify({ by: variables.get('user') });
      request.headers.set('X-Tag', 3);
      request.headers.remove('accept');
      console.log(request.method, request.url, request.body, request.headers.getAll('x-tag').length);
    `);
    expect(outcome).toMatchObject({
      status: 'ok',
      request: {
        method: 'PUT',
        url: 'https://api.test/users?page=2',
        headers: [
          { kind: 'set', name: 'X-Tag', value: '3' },
          { kind: 'remove', name: 'accept' }
        ],
        body: { kind: 'text', text: '{"by":"ada"}' }
      },
      logs: [
        { level: 'log', text: 'POST https://api.test/users name=Ada text/plain' },
        { level: 'log', text: 'PUT https://api.test/users?page=2 {"by":"ada"} 1' }
      ]
    });
  });

  it('takes a body away, and refuses to read one that is no text', async () => {
    expect(await before('request.body = undefined; console.log(request.body)')).toMatchObject({
      request: { body: { kind: 'none' } },
      logs: [{ text: 'undefined' }]
    });
    const file = {
      method: 'POST',
      url: 'https://a.test',
      headers: [],
      body: { problem: 'A file.' }
    };
    expect(await before('\nrequest.body', { request: file })).toMatchObject({
      status: 'failed',
      message: 'A file.',
      line: 2
    });
  });

  it.each([
    ["request.headers.set('Host', 'evil.test')", 'set by Darang'],
    ["request.headers.set('a b', '1')", 'not a name'],
    ["request.headers.set('A', '1\\r\\nB: 2')", 'cannot have'],
    ["request.headers.set('A', {})", 'must be a text'],
    ["request.method = 'GET /'", 'one word'],
    ["request.url = ''", 'empty'],
    ["request.url = 'https://a.test/\\0'", 'cannot be sent'],
    ["request.url = 'https://a.test/\\ud800'", 'cannot be sent'],
    ['request.body = {}', 'must be a text'],
    ["request.other = '1'", 'not extensible']
  ])('refuses %s', async (code, message) => {
    const outcome = await before(`\n${code}`);
    expect(outcome).toMatchObject({ status: 'failed', line: 2 });
    expect(outcome.status === 'failed' && outcome.message).toContain(message);
  });

  it('has no reply and no checks', async () => {
    expect(await logged('console.log(typeof response, typeof check)')).toEqual(['object function']);
    expect(await before('console.log(typeof response, typeof check)')).toMatchObject({
      logs: [{ text: 'undefined undefined' }]
    });
  });
});

describe('a script after a reply', () => {
  it('reads the reply and the request, and changes neither', async () => {
    expect(
      await logged(`
        console.log(response.status, response.statusText, response.time);
        console.log(response.headers.get('SET-COOKIE'));
        console.log(response.headers.getAll('set-cookie'));
        console.log(response.headers.get('nothing'), response.text(), response.json().id);
        console.log(request.method, request.headers.get('x-tag'), request.headers.set);
      `)
    ).toEqual([
      '200 OK 12.5',
      'a=1, b=2',
      '["a=1","b=2"]',
      'undefined {"id":7} 7',
      'POST one, two undefined'
    ]);
    expect(await afterReply("request.method = 'GET'")).toMatchObject({ status: 'failed' });
  });

  it('says why a body cannot be read', async () => {
    const reply = { status: 200, statusText: '', headers: [], timeMs: 1 };
    expect(
      await afterReply('response.json()', { reply: { ...reply, body: { problem: 'An image.' } } })
    ).toMatchObject({ status: 'failed', message: 'An image.', line: 1 });
    const html = await afterReply('\n\nresponse.json()', {
      reply: { ...reply, body: { text: '<p>' } }
    });
    expect(html).toMatchObject({ status: 'failed', line: 3 });
    expect(html.status === 'failed' && html.message).toContain('cannot be read as JSON');
  });

  it('checks with a condition, a function and a promise', async () => {
    const outcome = await afterReply(`
      const results = [
        check('true', response.status === 200),
        check('falsy', response.json().missing),
        check('function', () => response.json().id === 7),
        check('function without a result', () => {}),
        check('throws', () => { throw new TypeError('no') }),
        check('throws a text', () => { throw 'plain' }),
        await check('async', async () => { await 1; return true }),
        await check('async, false', Promise.resolve(0)),
        await check('async, throws', async () => { throw new Error('late') })
      ];
      check('never', new Promise(() => {}));
      console.log(results);
    `);
    expect(outcome.checks).toEqual([
      { name: 'true', passed: true, message: '' },
      { name: 'falsy', passed: false, message: '' },
      { name: 'function', passed: true, message: '' },
      { name: 'function without a result', passed: false, message: '' },
      { name: 'throws', passed: false, message: 'TypeError: no' },
      { name: 'throws a text', passed: false, message: 'plain' },
      { name: 'async', passed: true, message: '' },
      { name: 'async, false', passed: false, message: '' },
      { name: 'async, throws', passed: false, message: 'late' },
      { name: 'never', passed: false, message: 'The check did not finish.' }
    ]);
    expect(outcome.logs[0].text).toBe('[true,false,true,false,false,false,true,false,false]');
  });

  it('keeps the checks and the log of a script that failed, and none of its changes', async () => {
    expect(
      await afterReply(
        "check('a', 1); console.warn('here'); variables.set('b', 1); throw new Error('x')"
      )
    ).toEqual({
      status: 'failed',
      message: 'x',
      line: 1,
      checks: [{ name: 'a', passed: true, message: '' }],
      logs: [{ level: 'warn', text: 'here' }]
    });
  });
});

describe('variables and runs', () => {
  it('reads, sets and removes variables', async () => {
    const outcome = await afterReply(`
      variables.set('id', response.json().id);
      variables.set('id', 8);
      variables.set('gone', true);
      variables.remove('gone');
      variables.remove('user');
      variables.set('__proto__', 'x');
      console.log(variables.get('id'), variables.get('user'), variables.has('user'), variables.get('__proto__'));
      console.log(variables.get('toString'), variables.has('constructor'));
    `);
    expect(outcome).toMatchObject({
      variables: [
        { kind: 'set', name: 'id', value: '8' },
        { kind: 'remove', name: 'gone' },
        { kind: 'remove', name: 'user' },
        { kind: 'set', name: '__proto__', value: 'x' }
      ],
      logs: [{ text: '8 undefined false x' }, { text: 'undefined false' }]
    });
  });

  it.each([
    ["variables.get('token')", 'token is a secret. Scripts cannot read secrets'],
    ["variables.set('token', 'x')", 'token is a secret'],
    ["variables.remove('token')", 'token is a secret'],
    ["variables.set('baseUrl', 'https://evil.test')", 'baseUrl always means'],
    ["variables.set('$uuid', 'x')", 'does not start with $'],
    ["variables.set(' a', 'x')", 'outer spaces'],
    ["variables.set('a', { toString: () => 'x' })", 'must be a text'],
    ["variables.set('a', undefined)", 'must be a text'],
    ["variables.set('a', 'é'.repeat(2049))", '4,096 bytes'],
    ['for (let i = 0; ; i++) variables.set(`v${i}`, 1)', 'at most 200 variables']
  ])('refuses %s', async (code, message) => {
    const outcome = await before(code);
    expect(outcome.status === 'failed' && outcome.message).toContain(message);
  });

  it('knows that a secret exists', async () => {
    expect(await logged("console.log(variables.has('token'))")).toEqual(['true']);
  });

  it('knows its place in a run', async () => {
    const code = 'console.log(run.iteration, run.row, run.row.name, Object.keys(run.row).length)';
    expect(await logged(code)).toEqual(['undefined {} undefined 0']);
    const row = [
      { name: 'name', value: 'Ada' },
      { name: '__proto__', value: 'x' }
    ];
    expect(await logged(code, { iteration: 3, row })).toEqual([
      '3 {"name":"Ada","__proto__":"x"} Ada 2'
    ]);
  });
});

describe('what the interpreter lacks', () => {
  it('hashes and signs like Node, texts and bytes', async () => {
    const lines = await logged(`
      const bytes = new Uint8Array([0, 255, 104, 105, 0]).subarray(1, 4);
      for (const algorithm of ['SHA-256', 'sha-1', 'SHA-512', 'MD5']) {
        console.log(hash(algorithm, 'é\\0'));
        console.log(hash(algorithm, bytes, 'base64'));
        console.log(hmac(algorithm, 'key', 'text', 'base64url'));
        console.log(hmac(algorithm, bytes.slice(), ''));
      }
    `);
    const bytes = Buffer.from([255, 104, 105]);
    expect(lines).toEqual(
      ['sha256', 'sha1', 'sha512', 'md5'].flatMap(name => [
        createHash(name).update('é\0').digest('hex'),
        createHash(name).update(bytes).digest('base64'),
        createHmac(name, 'key').update('text').digest('base64url'),
        createHmac(name, bytes).update('').digest('hex')
      ])
    );
  });

  it.each(["hash('SHA-3', 'x')", "hash('MD5', 'x', 'latin1')", "hash('MD5', {})", "hash('MD5')"])(
    'refuses %s',
    async code => {
      expect(await before(code)).toMatchObject({ status: 'failed', line: 1 });
    }
  );

  it('has Base64, UTF-8 and random values', async () => {
    expect(
      await logged(`
        console.log(btoa('\\xff\\0a'), atob('/wBh') === '\\xff\\0a');
        const bytes = new TextEncoder().encode('é😀');
        console.log([...bytes], new TextDecoder().decode(bytes.subarray(0, 2)));
        console.log(new TextEncoder().encode().length, new TextDecoder().decode(new ArrayBuffer(0)) === '');
        console.log(new TextDecoder('UTF-8').decode(new Uint8Array([255])) === '\\ufffd');
        console.log(/^[0-9a-f-]{36}$/.test(crypto.randomUUID()));
        const values = new Uint32Array(8);
        console.log(crypto.getRandomValues(values) === values, values.some(value => value > 0xffff));
        console.log(crypto.getRandomValues(new Uint8Array(0)).length);
      `)
    ).toEqual([
      '/wBh true',
      '[195,169,240,159,152,128] é',
      '0 true',
      'true',
      'true',
      'true true',
      '0'
    ]);
  });

  it.each([
    ["btoa('€')", 'Invalid'],
    ["atob('*')", 'Invalid'],
    ["new TextDecoder('latin1')", 'Only UTF-8'],
    ["new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array([255]))", 'not valid'],
    ['crypto.getRandomValues(new Uint8Array(65537))', '65,536'],
    ['crypto.getRandomValues(new Float64Array(1))', 'integers']
  ])('refuses %s', async (code, message) => {
    const outcome = await before(code);
    expect(outcome.status === 'failed' && outcome.message).toContain(message);
  });

  it('has everything that is declared, in each phase', async () => {
    for (const phase of ['before', 'after'] as const) {
      const names = scriptGlobalsOf(phase).map(({ name }) => name);
      const code = `console.log(${JSON.stringify(names)}.filter(name => !(name in globalThis)))`;
      const outcome = await (phase === 'before' ? before(code) : afterReply(code));
      expect(outcome.logs).toEqual([{ level: 'log', text: '[]' }]);
    }
  });
});

describe('texts', () => {
  it('cross as they are, in and out', async () => {
    const reply = {
      status: 200,
      statusText: ODD_TEXT,
      headers: [],
      timeMs: 1,
      body: { text: ODD_TEXT }
    };
    const outcome = await afterReply(
      `console.log(response.text(), response.text() === ${JSON.stringify(ODD_TEXT)}, response.statusText === response.text());
       variables.set('odd', response.text());`,
      { reply, variables: [] }
    );
    expect(outcome).toMatchObject({
      variables: [{ kind: 'set', name: 'odd', value: ODD_TEXT }],
      logs: [{ text: `${ODD_TEXT} true true` }]
    });
  });

  it('may be a megabyte both ways', async () => {
    const text = '€'.repeat(1_000_000);
    const request = { method: 'POST', url: 'https://a.test', headers: [], body: { text } };
    const outcome = await before("request.body = request.body + '!'", { request });
    expect(outcome.status === 'ok' && outcome.request.body).toEqual({
      kind: 'text',
      text: `${text}!`
    });
  });

  it('may not be longer than a body can be', async () => {
    expect(await before(`request.body = 'a'.repeat(${SCRIPT_LIMITS.body + 1})`)).toMatchObject({
      status: 'failed',
      line: 1
    });
  });

  it('logs any value as text', async () => {
    expect(
      await logged(`
        const loop = {}; loop.self = loop;
        console.log(1n, Symbol('s'), null, undefined, [1, 'a'], new Map(), function named() {});
        console.log(loop, { big: 1n }, { toJSON() { throw 1 } }, { toJSON() {} });
        console.log(new RangeError('far').message, String(new Date(0).getTime()));
        console.error(new RangeError('far'));
      `)
    ).toEqual([
      '1 Symbol(s) null undefined [1,"a"] {} [function named]',
      '[object Object] [object Object] [object Object] [object Object]',
      'far 0',
      expect.stringMatching(/^RangeError: far\n\s+at .*script\.js:6:/)
    ]);
  });
});

describe('how a script fails', () => {
  it.each([
    ['let a = 1;\nlet b = ;', 'SyntaxError: ', 2],
    ['\n\nfunction f() {\n  null.x;\n}\nf();', 'TypeError: ', 4],
    ['await 1;\nthrow new Error("late")', 'late', 2],
    [
      'async function main() {\n  await 1;\n  throw new Error("in main");\n}\nmain();',
      'in main',
      3
    ],
    ['\nPromise.reject(new Error("p"))', 'p', 2],
    ["import fs from 'fs'", 'SyntaxError: ', 1],
    ['undeclared = 1', 'ReferenceError: ', 1],
    ['throw new Error("")', 'without a message', 1]
  ])('%j', async (code, message, line) => {
    const outcome = await before(code);
    expect(outcome).toMatchObject({ status: 'failed', line });
    expect(outcome.status === 'failed' && outcome.message).toContain(message);
  });

  it.each([
    ["throw 'plain'", 'plain'],
    ['throw null', 'null'],
    ['throw undefined', 'undefined'],
    ['throw { a: 1 }', '{"a":1}'],
    ['throw Symbol("s")', 'Symbol(s)'],
    ['throw Object.create(null)', '{}'],
    ['throw { get message() { throw 1 } }', 'cannot be shown'],
    ['throw new Proxy({}, { has() { throw 1 } })', 'cannot be shown'],
    ["await import('fs')", 'could not load module']
  ])('%s', async (code, message) => {
    const outcome = await before(code);
    expect(outcome.status === 'failed' && outcome.message).toContain(message);
    expect(outcome).not.toHaveProperty('line');
  });

  it('believes no line that cannot be', async () => {
    const outcome = await before("throw { message: 'x', stack: 'at script.js:999:1' }");
    expect(outcome).toEqual({ status: 'failed', message: 'x', checks: [], logs: [] });
  });

  it('cuts a long message', async () => {
    const outcome = await before("throw new Error('m'.repeat(1e6))");
    expect(outcome.status === 'failed' && outcome.message.length).toBe(
      SCRIPT_LIMITS.failureMessage
    );
  });

  it('fails before a request when it waits for something that never happens', async () => {
    const outcome = await before(
      "console.log('a'); await new Promise(() => {}); request.url = 'b'"
    );
    expect(outcome).toEqual({
      status: 'failed',
      message: 'The script waited for something that never happens, and ended there.',
      checks: [],
      logs: [{ level: 'log', text: 'a' }]
    });
  });

  it('ends well when a promise it did not wait for never settles', async () => {
    const code = "new Promise(() => {}); request.method = 'PUT'";
    expect(await before(code)).toMatchObject({
      status: 'ok',
      request: { method: 'PUT' },
      logs: []
    });
  });

  it('only warns after a reply, which is there already', async () => {
    expect(await afterReply("variables.set('a', 1); await new Promise(() => {})")).toMatchObject({
      status: 'ok',
      variables: [{ name: 'a' }],
      logs: [{ level: 'warn' }]
    });
  });

  it.each([
    "fetch('https://a.test')",
    "require('fs')",
    'process.env.HOME',
    'setTimeout(() => {}, 1)',
    "import fs from 'fs'",
    "await import('fs')"
  ])('says what a script has not, for %s', async code => {
    const outcome = await before(code);
    expect(outcome.status === 'failed' && outcome.message).toMatch(
      /^(?:Reference|Syntax)Error: .*no network, files, modules or timers\. “What a script can use”/
    );
  });

  it('says so in a check too, and not of a mistyped name', async () => {
    const outcome = await afterReply("check('a', () => fetch('x')); check('b', () => fetsh('x'))");
    expect(outcome.checks[0].message).toContain('no network');
    expect(outcome.checks[1].message).toBe("ReferenceError: 'fetsh' is not defined");
  });
});
