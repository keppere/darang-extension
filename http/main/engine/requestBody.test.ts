import { truncateSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpBody } from '@ext/http/shared/collection.types';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
let folder: string;
beforeEach(async () => {
  engine = await startEngine();
  folder = await mkdtemp(join(tmpdir(), 'darang-body-'));
});
afterEach(async () => {
  closeServers();
  await engine.stop();
  await rm(folder, { recursive: true, force: true });
});

interface Received {
  type: string | undefined;
  length: string | undefined;
  body: Buffer;
}

/** A server that notes each request's body, and sends the first one on when `next` is given. */
async function receiver(next?: string): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const url = await serve((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { 'content-type': type, 'content-length': length } = request.headers;
      received.push({ type, length, body: Buffer.concat(chunks) });
      if (next && request.url === '/') response.writeHead(307, { Location: next });
      response.end();
    });
  });
  return { url, received };
}

const post = (url: string, body: HttpBody, environment: object = {}) =>
  engine.send({ method: 'POST', url, body }, environment);

describe('a body with files', () => {
  it('sends a large file as it is', async () => {
    const path = join(folder, 'data.bin');
    const bytes = Buffer.alloc(3_000_000, 'pattern ');
    await writeFile(path, bytes);
    const { url, received } = await receiver();
    expect(await post(url, { kind: 'file', path })).toMatchObject({ kind: 'reply' });
    expect(received[0]).toMatchObject({ type: 'application/octet-stream', length: '3000000' });
    expect(received[0].body.equals(bytes)).toBe(true);
  });

  it('sends a form a server can read, whatever its names hold', async () => {
    const path = join(folder, 'a "b".txt');
    await writeFile(path, 'file text');
    const { url, received } = await receiver();
    await post(
      url,
      {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: '1', name: 'plain', value: 'line 1\r\nline 2 é' },
          { kind: 'text', id: '2', name: 'a"\r\nX-Bad: 1', value: '{{key}}' },
          { kind: 'text', id: '3', name: 'off', value: 'x', enabled: false },
          { kind: 'file', id: '4', name: 'upload', path, contentType: 'text/csv' }
        ]
      },
      { baseUrl: url, secrets: [{ id: 's', name: 'key', value: 'hunter2' }] }
    );
    const [{ type, length, body }] = received;
    expect(Number(length)).toBe(body.length);
    const form = await new Response(new Uint8Array(body), {
      headers: { 'Content-Type': type ?? '' }
    }).formData();
    expect(form.get('plain')).toBe('line 1\r\nline 2 é');
    expect([...form.values()]).toContain('hunter2');
    expect([...form.keys()]).toHaveLength(3);
    expect(body.toString()).not.toContain('\r\nX-Bad');
    const file = form.get('upload') as File;
    expect([file.type, await file.text()]).toEqual(['text/csv', 'file text']);
  });

  it('asks before a redirect sends a file elsewhere, and then sends it again from the start', async () => {
    const path = join(folder, 'a.txt');
    await writeFile(path, 'file text');
    const target = await receiver();
    const start = await receiver(`${target.url}/next`);
    const paused = await engine.send(
      { method: 'POST', url: start.url, body: { kind: 'file', path } },
      {},
      { sendId: 'files' }
    );
    expect(paused).toMatchObject({ kind: 'ask', ask: { origin: target.url, sendsFiles: true } });
    expect(target.received).toEqual([]);
    await engine.call('answer', { sendId: 'files', isAllowed: true });
    expect([start, target].map(({ received }) => received[0].body.toString())).toEqual([
      'file text',
      'file text'
    ]);
  });

  it('says which file could not be read, and connects to nobody', async () => {
    const { url, received } = await receiver();
    expect(await post(url, { kind: 'file', path: join(folder, 'gone.txt') })).toMatchObject({
      kind: 'failed',
      message: 'The file "gone.txt" could not be read: it is not there.'
    });
    expect(await post(url, { kind: 'file', path: folder })).toMatchObject({
      message: expect.stringContaining('not a file')
    });
    expect(received).toEqual([]);
  });

  it('stops, and says why, when a file gets shorter on the way', async () => {
    const path = join(folder, 'shrinks.bin');
    await writeFile(path, Buffer.alloc(8 * 1024 * 1024));
    const url = await serve(request => {
      request.once('data', () => truncateSync(path, 0));
      request.on('error', () => {});
      request.resume();
    });
    expect(await post(url, { kind: 'file', path })).toMatchObject({
      kind: 'failed',
      message: 'The file "shrinks.bin" could not be read: it became shorter while it was sent.'
    });
  });
});
