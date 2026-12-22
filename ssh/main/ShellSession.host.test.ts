import { describe, it, expect, vi } from 'vitest';
import type { SshPortMessage } from '@ext/ssh/shared/types';
import { ShellSession as SshSession, type ShellChannel } from './ShellSession';
import type { SessionPort } from './SessionBase';
import { clampSize } from '../shared/terminalSize';

class FakePort implements SessionPort {
  readonly received: SshPortMessage[] = [];
  closed = false;
  private listeners: Array<(e: { data: unknown }) => void> = [];
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {
    this.closed = true;
  }
  send(msg: SshPortMessage): void {
    for (const l of this.listeners) l({ data: msg });
  }
  /** Everything this tab would show: the replayed screen, then live output. */
  get shown(): string {
    return this.received
      .map(m => (m.t === 'replay' ? m.data : m.t === 'data' ? Buffer.from(m.data).toString() : ''))
      .join('');
  }
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe('SshSession reattach', () => {
  it('shows output that lands mid-reattach exactly once — not in the replay and again live', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    session.output(Buffer.from('before\r\n'));

    const port = new FakePort();
    const attaching = session.attach(port, true);
    // attach() is now awaiting the screen; this is the window the race lived in.
    session.output(Buffer.from('during\r\n'));
    await attaching;
    session.output(Buffer.from('after\r\n'));

    expect(count(port.shown, 'before')).toBe(1);
    expect(count(port.shown, 'during')).toBe(1);
    expect(count(port.shown, 'after')).toBe(1);
    // …and in that order.
    const text = port.shown;
    expect(text.indexOf('before')).toBeLessThan(text.indexOf('during'));
    expect(text.indexOf('during')).toBeLessThan(text.indexOf('after'));
    session.dispose();
  });

  it('keeps output from a mid-reattach chunk on the screen for the next reattach', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const first = new FakePort();
    const attaching = session.attach(first, true);
    session.output(Buffer.from('kept-on-screen\r\n'));
    await attaching;

    const second = new FakePort();
    await session.attach(second, true);
    const replay = second.received.find(m => m.t === 'replay');
    expect(replay?.t === 'replay' && replay.data).toContain('kept-on-screen');
    session.dispose();
  });

  it('lets go of the port when the tab says it is detaching', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const port = new FakePort();
    await session.attach(port, false);
    port.send({ t: 'detach' });
    expect(port.closed).toBe(true);
    expect(session.isAttached).toBe(false);
    session.dispose();
  });

  it('preserves held output on the headless screen if detached mid-reattach', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    session.output(Buffer.from('first\r\n'));

    const first = new FakePort();
    const attaching = session.attach(first, true);
    session.output(Buffer.from('mid-detach\r\n'));
    session.detach();
    await attaching;

    const second = new FakePort();
    await session.attach(second, true);
    const replay = second.received.find(m => m.t === 'replay');
    expect(replay?.t === 'replay' && replay.data).toContain('mid-detach');
    session.dispose();
  });

  it('writes binary input to the channel as raw latin1 bytes', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const written: Array<string | Buffer> = [];
    const channel: ShellChannel = {
      write: data => written.push(data),
      setWindow: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      close: vi.fn()
    };
    session.bindChannel(channel);
    const port = new FakePort();
    await session.attach(port, false);

    port.send({ t: 'input', data: '\x1b[M \x90\xa0', binary: true });
    port.send({ t: 'input', data: 'abc' });

    expect(written[0]).toEqual(Buffer.from('\x1b[M \x90\xa0', 'latin1'));
    expect(written[1]).toBe('abc');
    session.dispose();
  });
});

describe('clampSize', () => {
  it('keeps a normal terminal size', () => {
    expect(clampSize(120, 40)).toEqual({ cols: 120, rows: 40 });
  });

  it('falls back instead of crashing the worker on nonsense from the renderer', () => {
    expect(clampSize(0, -3)).toEqual({ cols: 80, rows: 24 });
    expect(clampSize(Number.NaN, 'x')).toEqual({ cols: 80, rows: 24 });
    expect(clampSize(undefined, null)).toEqual({ cols: 80, rows: 24 });
  });

  it('floors fractions and caps absurd sizes', () => {
    expect(clampSize(80.9, 24.2)).toEqual({ cols: 80, rows: 24 });
    expect(clampSize(1e9, 1e9)).toEqual({ cols: 1000, rows: 500 });
  });
});

describe('SshSession logging', () => {
  it('appends all output to the chosen file until told to stop', async () => {
    const { mkdtempSync, readFileSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const file = join(mkdtempSync(join(tmpdir(), 'darang-log-')), 'session.log');

    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const port = new FakePort();
    await session.attach(port, false);
    session.output(Buffer.from('before\r\n'));
    port.send({ t: 'log', path: file });
    session.output(Buffer.from('logged\r\n'));
    port.send({ t: 'log', path: null });
    session.output(Buffer.from('after\r\n'));
    await new Promise(r => setTimeout(r, 50));

    expect(readFileSync(file, 'utf8')).toBe('logged\r\n');
    expect(port.received.filter(m => m.t === 'log-state')).toEqual([
      { t: 'log-state', path: file },
      { t: 'log-state', path: null }
    ]);
    session.dispose();
  });

  it('refuses a relative path, or a file that is not a .log/.txt', async () => {
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const port = new FakePort();
    await session.attach(port, false);
    port.send({ t: 'log', path: 'relative.log' });
    expect(port.received.at(-1)).toMatchObject({ t: 'log-state', path: null });
    port.send({ t: 'log', path: '/home/ada/.ssh/authorized_keys' });
    expect(port.received.at(-1)).toMatchObject({ t: 'log-state', path: null });
    session.dispose();
  });

  it('closes the log when the session ends', async () => {
    const { mkdtempSync, readFileSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const file = join(mkdtempSync(join(tmpdir(), 'darang-log-')), 'end.log');
    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const port = new FakePort();
    await session.attach(port, false);
    port.send({ t: 'log', path: file });
    session.output(Buffer.from('last words\r\n'));
    session.dispose();
    await new Promise(r => setTimeout(r, 50));
    expect(readFileSync(file, 'utf8')).toBe('last words\r\n');
  });

  it('logs output arriving mid-reattach exactly once', async () => {
    const { mkdtempSync, readFileSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const file = join(mkdtempSync(join(tmpdir(), 'darang-log-')), 'reattach.log');

    const session = new SshSession('s1', 80, 24, 1000, () => {});
    const first = new FakePort();
    await session.attach(first, false);
    first.send({ t: 'log', path: file });
    session.output(Buffer.from('before\r\n'));

    const second = new FakePort();
    const attaching = session.attach(second, true);
    session.output(Buffer.from('during\r\n'));
    await attaching;
    session.output(Buffer.from('after\r\n'));
    session.dispose();
    await new Promise(r => setTimeout(r, 50));

    expect(readFileSync(file, 'utf8')).toBe('before\r\nduring\r\nafter\r\n');
  });
});
