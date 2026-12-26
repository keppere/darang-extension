import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

/** Sets cookies at `/login` and sends it on to `/home`. Notes the cookies of every request. */
async function site(): Promise<{ url: string; received: (string | undefined)[] }> {
  const received: (string | undefined)[] = [];
  const url = await serve((request, response) => {
    received.push(request.headers.cookie);
    if (request.url === '/login') {
      response.setHeader('Set-Cookie', ['sid=hunter2; Path=/; HttpOnly', 'theme=dark; Path=/']);
      response.writeHead(302, { Location: '/home' });
    }
    response.end();
  });
  return { url, received };
}

describe('cookies of a send', () => {
  it('are kept from every hop, and sent with the next one', async () => {
    const { url, received } = await site();
    const outcome = await engine.send({ url: `${url}/login` }, {}, { cookieJarId: 'dev' });
    await engine.send({ url }, {}, { cookieJarId: 'dev' });
    expect(received).toEqual([undefined, 'sid=hunter2; theme=dark', 'sid=hunter2; theme=dark']);
    expect(JSON.stringify(outcome)).not.toContain('hunter2');
  });

  it('stay in their environment', async () => {
    const { url, received } = await site();
    await engine.send({ url: `${url}/login` }, {}, { cookieJarId: 'dev' });
    await engine.send({ url }, {}, { cookieJarId: 'production' });
    await engine.send({ url });
    expect(received.slice(2)).toEqual([undefined, undefined]);
    await engine.send({ url: `${url}/login` });
    expect(received.at(-1)).toBeUndefined();
  });

  it('give way to a Cookie header the user wrote', async () => {
    const { url, received } = await site();
    await engine.send({ url: `${url}/login` }, {}, { cookieJarId: 'dev' });
    const headers = [{ id: 'h', name: 'cookie', value: 'mine=1' }];
    await engine.send({ url, headers }, {}, { cookieJarId: 'dev' });
    expect(received.at(-1)).toBe('mine=1');
  });

  it('are not sent on once the user cleared them while a question waits', async () => {
    const received: (string | undefined)[] = [];
    const other = await serve((request, response) => {
      received.push(request.headers.cookie);
      response.end();
    });
    const start: string = await serve((request, response) => {
      if (request.url === '/login') response.setHeader('Set-Cookie', 'sid=hunter2; Path=/');
      else response.writeHead(307, { Location: `${other}/` });
      response.end();
    });
    const cookieJarId = 'dev';
    await engine.send({ url: `${start}/login` }, {}, { cookieJarId });
    const paused = await engine.send(
      { method: 'POST', url: start, body: { kind: 'text', text: '{{key}}' } },
      { baseUrl: start, secrets: [{ id: 's', name: 'key', value: 'a-secret' }] },
      { sendId: 'waits', cookieJarId }
    );
    expect(paused.kind).toBe('ask');
    await engine.handle({ type: 'forget-cookies', jarId: cookieJarId });
    await engine.call('answer', { sendId: 'waits', isAllowed: true });
    expect(received).toEqual([undefined]);
  });

  it('are listed without values, shown one at a time, and forgotten', async () => {
    const { url } = await site();
    const jarId = 'dev';
    expect(await engine.call('cookies', { jarId })).toEqual([]);
    await engine.send({ url: `${url}/login` }, {}, { cookieJarId: jarId });
    const [sid, theme] = await engine.call('cookies', { jarId });
    expect(sid).toMatchObject({ name: 'sid', isHttpOnly: true });
    expect(JSON.stringify([sid, theme])).not.toMatch(/hunter2|dark/);
    expect(await engine.call('cookie-value', { jarId, cookieId: sid.id })).toBe('hunter2');

    await engine.handle({ type: 'forget-cookies', jarId, cookieId: sid.id });
    expect(await engine.call('cookie-value', { jarId, cookieId: sid.id })).toBeUndefined();
    expect(await engine.call('cookies', { jarId })).toEqual([theme]);
    await engine.handle({ type: 'forget-cookies', jarId });
    expect(await engine.call('cookies', { jarId })).toEqual([]);
  });
});
