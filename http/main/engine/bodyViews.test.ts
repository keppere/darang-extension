import { readdir, readFile, writeFile } from 'node:fs/promises';
import type http from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpOpenedBodyView, HttpReply } from '@ext/http/shared/send.types';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

const SECRET = 'hunter2';
const answer =
  (body: string | Buffer, type = 'application/json', status = 200): http.RequestListener =>
  (_request, response) => {
    response.writeHead(status, { 'Content-Type': type });
    response.end(body);
  };

async function send(listener: http.RequestListener, options = {}): Promise<HttpReply> {
  const base = await serve(listener);
  const outcome = await engine.send(
    { url: `${base}/x` },
    { baseUrl: base, secrets: [{ id: 's', name: 'token', value: SECRET }] },
    options
  );
  if (outcome.kind !== 'reply') throw new Error(JSON.stringify(outcome));
  return outcome.reply;
}

const read = async (opened: HttpOpenedBodyView): Promise<string> => {
  if (!opened.ok) throw new Error(opened.reason);
  const part = await engine.call('read', { replyId: opened.viewId, start: 0, length: 100_000 });
  return part.text;
};

describe('views of a body', () => {
  it('formats and filters a masked copy, and removes it with the reply', async () => {
    const { replyId } = await send(answer(`{"a":[1,2,{"key":"${SECRET}"}]}`));
    const formatted = await engine.call('open-view', {
      replyId,
      view: { kind: 'formatted', format: 'json' }
    });
    expect(await read(formatted)).toBe(
      '{\n  "a": [\n    1,\n    2,\n    {\n      "key": "••••"\n    }\n  ]\n}'
    );
    const filter = (path: string) =>
      engine.call('open-view', { replyId, view: { kind: 'filter', path } });
    const first = await filter('$.a[0]');
    const second = await filter('$..key');
    expect(second).toMatchObject({ ok: true, count: 1 });
    expect(await read(second)).toBe('[\n  "••••"\n]');
    expect(await filter('$.a[0]')).toEqual(first);
    for (const path of ['$.b', '$.c', '$.d', '$.e']) await filter(path);
    await expect(read(first)).rejects.toThrow('no longer kept');
    expect(await filter('$[')).toMatchObject({ ok: false, reason: 'bad-filter' });

    await engine.handle({ type: 'discard', replyIds: [replyId] });
    expect(await readdir(engine.bodyFolder)).toEqual([]);
    await expect(read(second)).rejects.toThrow('no longer kept');
  });

  it('says why a body cannot be formatted', async () => {
    const view = { kind: 'formatted', format: 'json' } as const;
    const { replyId } = await send(answer('<p>no</p>'));
    expect(await engine.call('open-view', { replyId, view })).toEqual({
      ok: false,
      reason: 'not-formattable'
    });
    const large = await send(answer(`"${'x'.repeat(5 * 1024 * 1024)}"`), {
      maxBodyBytes: 6 * 1024 * 1024
    });
    expect(await engine.call('open-view', { replyId: large.replyId, view })).toEqual({
      ok: false,
      reason: 'too-large'
    });
  });

  it.each([
    // The second byte of each character is a first byte too.
    ['shift_jis', Buffer.concat([Buffer.from('a'), Buffer.alloc(600, 0x83)])],
    ['iso-2022-jp', Buffer.from(`\x1b$B${'%"'.repeat(300)}\x1b(B`, 'latin1')]
  ])('reads %s, where a character can only be told from the start', async (charset, before) => {
    const bytes = Buffer.concat([before, Buffer.from(` ${SECRET} end`)]);
    const { replyId, body } = await send(answer(bytes, `text/plain; charset=${charset}`));
    const whole = new TextDecoder(charset).decode(bytes).replace(SECRET, '••••');
    expect(body.firstPart?.text).toBe(whole);
    let text = '';
    let start = 0;
    for (;;) {
      const part = await engine.call('read', { replyId, start, length: 50 });
      if (part.end === start) break;
      text += part.text;
      start = part.end;
    }
    expect(text).toBe(whole);
  });
});

describe('a download', () => {
  const download = (listener: http.RequestListener, downloadTo: string) =>
    send(listener, { downloadTo, maxBodyBytes: 10 });

  it('goes to the chosen file whole, whatever its size, and nowhere else', async () => {
    const file = join(engine.folder, 'file.bin');
    await writeFile(file, 'old');
    const { body } = await download(answer('0123456789abcdef'), file);
    expect(body).toMatchObject({ size: 16, savedTo: file });
    expect(body.firstPart).toBeUndefined();
    expect(await readFile(file, 'utf8')).toBe('0123456789abcdef');
    expect(await readdir(engine.folder)).toEqual(['file.bin']);
  });

  it('tells when the file has a secret in it, also far from its start', async () => {
    const file = join(engine.folder, 'file.txt');
    const filler = 'x'.repeat(1024 * 1024 - 3);
    const found = await download(answer(`${filler}${SECRET}${filler}`), file);
    expect(found.body).toMatchObject({ savedTo: file, savedSecrets: 'found' });
    expect(await readFile(file, 'utf8')).toContain(SECRET);
    const none = await download(answer(filler), file);
    expect(none.body.savedTo).toBe(file);
    expect(none.body.savedSecrets).toBeUndefined();
  });

  it('leaves the file as it was when the body is cut off or the request is cancelled', async () => {
    const file = join(engine.folder, 'file.bin');
    await writeFile(file, 'old');
    const { body } = await download((_request, response) => {
      response.writeHead(200, { 'Content-Length': '100' });
      response.write('some');
      setTimeout(() => response.destroy(), 50);
    }, file);
    expect(body.problem?.kind).toBe('incomplete');
    expect(body.savedTo).toBeUndefined();

    const base = await serve((_request, response) => {
      response.writeHead(200);
      response.write('some');
    });
    const sending = engine.send({ url: base }, {}, { sendId: 'stop', downloadTo: file });
    await expect.poll(async () => (await readdir(engine.folder)).length).toBe(2);
    await engine.handle({ type: 'cancel', sendId: 'stop' });
    expect(await sending).toEqual({ kind: 'cancelled' });
    expect(await readdir(engine.folder)).toEqual(['file.bin']);
    expect(await readFile(file, 'utf8')).toBe('old');
  });

  it('does not take the page of an error for the file', async () => {
    const file = join(engine.folder, 'file.bin');
    const { body } = await download(answer('{"no":1}', 'application/json', 404), file);
    expect(body.savedTo).toBeUndefined();
    expect(body.firstPart?.text).toBe('{"no":1}');
    expect(await readdir(engine.folder)).not.toContain('file.bin');
  });
});
