import { describe, expect, it, vi } from 'vitest';
import type * as Limits from '@ext/http/shared/scripts/scriptLimits';
import { afterReply, before } from './testing/runScript';

const TIME_MS = 400;

vi.mock('@ext/http/shared/scripts/scriptLimits', async importOriginal => {
  const actual = await importOriginal<typeof Limits>();
  return { ...actual, SCRIPT_LIMITS: { ...actual.SCRIPT_LIMITS, timeMs: 400 } };
});

describe('a script that does not end', () => {
  it.each([
    ['a loop', '\nfor (;;) {}'],
    ['a loop that catches', 'for (;;) { try { for (;;) {} } catch {} finally { continue } }'],
    ['a chain of promises', 'const f = () => Promise.resolve().then(f); f()'],
    ['a chain of native jobs', 'const p = { then(r) { r(p) } }; Promise.resolve(p)'],
    ['an async loop', '(async () => { for (;;) { try { await 1 } catch {} } })()'],
    ['a loop after an await', 'await 1; for (;;) {}'],
    ['a regular expression', "/^(a+)+$/.test('a'.repeat(40) + 'b')"],
    ['a sort', '[...Array(1e5).keys()].sort(() => { for (;;) {} })'],
    ['calls of the host', "for (;;) hash('SHA-512', 'x')"],
    ['long operations', "const t = 'x'.repeat(1e6); for (;;) hash('SHA-512', t)"],
    ['a check', "check('x', () => { for (;;) {} })"],
    ['a getter in what is logged', 'console.log({ get a() { for (;;) {} } })'],
    ['a toJSON in what is logged', 'console.log({ toJSON() { for (;;) {} } })'],
    ['a proxy in what is logged', 'console.log(new Proxy({}, { ownKeys() { for (;;) {} } }))']
  ])('stops %s', async (_, code) => {
    const startedAt = performance.now();
    const outcome = await afterReply(code);
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(outcome.status === 'failed' && outcome.message).toContain('ran for more than');
    expect(performance.now() - startedAt).toBeLessThan(TIME_MS + 3_000);
  });

  it('names no line for it: the interpreter does not know the line of a loop', async () => {
    expect(await before('const a = 1;\n\nfor (;;) {}')).not.toHaveProperty('line');
  });

  it.each([
    'throw { get message() { for (;;) {} } }',
    'throw { message: { toString() { for (;;) {} } } }',
    'throw new Proxy({}, { has() { for (;;) {} } })',
    'throw { toJSON() { for (;;) {} } }'
  ])('gives up on explaining %s', async code => {
    expect(await before(code)).toMatchObject({
      status: 'failed',
      message: 'The script threw a value that cannot be shown.'
    });
  });
});
