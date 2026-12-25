import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeServers, listen } from './engine/testing/engineHarness';
import { listenForCallback, readCallbackAddress } from './oauthCallback';

const controllers: AbortController[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const controller of controllers.splice(0)) controller.abort(new Error('over'));
  closeServers();
});

async function waitFor(state = 'right', redirectUrl?: string) {
  const address = readCallbackAddress(redirectUrl);
  if (!address) throw new Error('a usable address');
  const controller = new AbortController();
  controllers.push(controller);
  return { controller, ...(await listenForCallback(address, state, controller.signal)) };
}

describe('the address the browser comes back to', () => {
  it.each([
    [undefined, { host: '127.0.0.1', port: 0, path: '/callback' }],
    ['http://localhost:8080/cb', { host: '127.0.0.1', port: 8080, path: '/cb' }],
    ['http://[::1]:8080', { host: '::1', port: 8080, path: '/' }],
    ['https://localhost:8080/cb', undefined],
    ['http://localhost/cb', undefined],
    ['http://example.com:8080/cb', undefined],
    ['http://localhost.example.com:8080/cb', undefined],
    ['http://me@localhost:8080/cb', undefined],
    ['http://localhost:8080/cb?x=1', undefined],
    ['http://localhost:0/cb', undefined],
    ['http://localhost:8080/{{secret}}', undefined],
    ['nonsense', undefined]
  ])('%s', (text, expected) => {
    const address = readCallbackAddress(text);
    if (expected) expect(address).toMatchObject(expected);
    else expect(address).toBeUndefined();
  });

  it('is told to the provider as the user wrote it', () => {
    expect(readCallbackAddress(' http://LocalHost:8080 ')?.redirectUrl).toBe(
      'http://LocalHost:8080'
    );
  });
});

describe('waiting for the browser', () => {
  it('takes the code once, and only with the right state', async () => {
    const { redirectUrl, wait } = await waitFor();
    const get = async (query: string) => (await fetch(`${redirectUrl}${query}`)).status;
    expect(await get('?code=x&state=wrong')).toBe(400);
    expect(await get('?code=x')).toBe(400);
    expect(await get('?code=x&code=y&state=right')).toBe(400);
    expect(await get('?error=denied&state=wrong')).toBe(400);
    expect(await get('/other?code=x&state=right')).toBe(404);
    expect((await fetch(`${redirectUrl}?code=x&state=right`, { method: 'POST' })).status).toBe(404);
    const page = await fetch(`${redirectUrl}?code=good&state=right`);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).not.toContain('good');
    expect(await wait()).toEqual({ ok: true, code: 'good' });
    await expect(fetch(redirectUrl)).rejects.toThrow();
  });

  it('passes on why the provider refused, and never as markup', async () => {
    const { redirectUrl, wait } = await waitFor();
    const reason = encodeURIComponent('<b>No access</b>');
    const page = await fetch(
      `${redirectUrl}?error=access_denied&error_description=${reason}&state=right`
    );
    expect(await page.text()).not.toContain('No access');
    expect(await wait()).toEqual({
      ok: false,
      message: 'The provider refused the sign-in: <b>No access</b>'
    });
  });

  it('says that the port is taken', async () => {
    const port = await listen(createServer());
    await expect(waitFor('right', `http://127.0.0.1:${port}/cb`)).rejects.toThrow(
      `Another program uses port ${port}`
    );
  });

  it('ends when it is cancelled, and by itself 5 minutes after the browser was opened', async () => {
    const { controller, redirectUrl, wait } = await waitFor();
    controller.abort(new Error('cancelled'));
    await expect(wait()).rejects.toThrow('cancelled');
    await expect(fetch(redirectUrl)).rejects.toThrow();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const second = await waitFor();
    vi.advanceTimersByTime(9 * 60_000);
    const result = second.wait();
    vi.advanceTimersByTime(5 * 60_000 - 1);
    vi.useRealTimers();
    expect((await fetch(second.redirectUrl)).status).toBe(400);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const third = await waitFor();
    const late = third.wait();
    vi.advanceTimersByTime(5 * 60_000);
    vi.useRealTimers();
    expect(await late).toMatchObject({ ok: false });
    await expect(fetch(third.redirectUrl)).rejects.toThrow();
    second.controller.abort(new Error('over'));
    await expect(result).rejects.toThrow('over');
  });
});
