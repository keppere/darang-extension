import { duplexPair } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { WebSocketSession } from './webSocket';

const TIMES = { quietMs: 60_000, closeMs: 60_000 };
const CANCELLED = new Error('cancelled');
/** A close with the code 1000, as a server sends it. */
const CLOSE_FRAME = Buffer.from([0x88, 2, 0x03, 0xe8]);
const HELLO_FRAME = Buffer.from([0x81, 2, 0x68, 0x69]);

function open({ first = Buffer.alloc(0), signal = new AbortController().signal } = {}) {
  const [socket, server] = duplexPair();
  const take = vi.fn();
  const start = () => new WebSocketSession(socket, { first, take, signal, times: TIMES });
  return { socket, server, take, start };
}

it('is cancelled while the last frame is on its way', async () => {
  const cancel = new AbortController();
  // Nobody reads the other side, so its end never comes.
  const { socket, start } = open({ signal: cancel.signal, first: CLOSE_FRAME });
  socket.cork();
  const session = start();
  cancel.abort(CANCELLED);
  await expect(session.ended).rejects.toBe(CANCELLED);
});

it('takes nothing when it was cancelled before', async () => {
  const { take, start } = open({ signal: AbortSignal.abort(CANCELLED), first: HELLO_FRAME });
  await expect(start().ended).rejects.toBe(CANCELLED);
  expect(take).not.toHaveBeenCalled();
});

it('ends at once when the connection breaks after the close', async () => {
  const { socket, start } = open({ first: CLOSE_FRAME });
  socket.cork();
  const session = start();
  socket.destroy();
  await expect(session.ended).resolves.toMatchObject({ by: 'server', code: 1000 });
});

it('notices a server that had hung up already', async () => {
  const { socket, server, start } = open();
  server.end();
  server.resume();
  socket.resume();
  await vi.waitFor(() => expect(socket.readableEnded).toBe(true));
  await expect(start().ended).resolves.toMatchObject({ by: 'loss' });
});

it('does not take a message for a connection that is gone', async () => {
  const { socket, start } = open();
  const session = start();
  socket.destroy();
  expect(() => session.send('hello')).toThrow('has ended');
  session.stop();
  await expect(Promise.race([session.ended, wait(1000)])).resolves.toMatchObject({ by: 'user' });
});

it('tells the server that it leaves when it is cancelled', async () => {
  const cancel = new AbortController();
  const { server, start } = open({ signal: cancel.signal });
  const received: Buffer[] = [];
  server.on('data', (chunk: Buffer) => received.push(chunk));
  const session = start();
  cancel.abort(CANCELLED);
  await expect(session.ended).rejects.toBe(CANCELLED);
  await vi.waitFor(() => expect(received[0]?.[0]).toBe(0x88));
});
