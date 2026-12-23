/**
 * The Monitor against real OpenSSH servers from e2e/ssh-lab (Ubuntu 18.04 with
 * procps, Alpine with busybox). Start them with `e2e/ssh-lab/lab.sh up` and
 * run with the SSH_LAB / SSH_LAB_KEY it prints; skipped otherwise.
 */
import { readFile } from 'fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'ssh2';
import type { SshHostConfig, SshPortMessage, SshPrompt } from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import type { SessionPort } from '../SessionBase';

vi.setConfig({ testTimeout: 30_000 });

const LAB = (process.env.SSH_LAB ?? '').split(',').filter(Boolean);
const KEY = process.env.SSH_LAB_KEY ?? '';

let connections: SshHostConnection[] = [];
afterEach(() => {
  for (const c of connections) c.shutdown();
  connections = [];
});

class Tab implements SessionPort {
  readonly received: SshPortMessage[] = [];
  private listeners: Array<(e: { data: unknown }) => void> = [];
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    // Trust the lab's host key for this run only.
    if (message.t === 'prompt' && (message.prompt as SshPrompt).kind === 'hostkey-unknown') {
      setImmediate(() =>
        this.listeners.forEach(l =>
          l({
            data: {
              t: 'prompt-answer',
              promptId: message.promptId,
              answer: { kind: 'hostkey', decision: 'accept-once' }
            }
          })
        )
      );
    }
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {}
  of<T extends SshPortMessage['t']>(t: T): Extract<SshPortMessage, { t: T }>[] {
    return this.received.filter((m): m is Extract<SshPortMessage, { t: T }> => m.t === t);
  }
  async until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${what}: ${JSON.stringify(this.received.at(-1))}`);
      }
      await new Promise(r => setTimeout(r, 50));
    }
  }
}

describe.runIf(LAB.length > 0 && KEY)('Monitor on real OpenSSH servers', () => {
  it.each(LAB)('%s: reports the OS and live samples', async target => {
    const [host, port] = target.split(':');
    const connection = new SshHostConnection({
      lookupKnownHosts: async () => [],
      saveKnownHost: () => {},
      reportStatus: () => {},
      onIdle: () => {},
      readFile: path => readFile(path),
      createClient: () => new Client(),
      env: { platform: process.platform }
    });
    connections.push(connection);
    const config: SshHostConfig = {
      id: target,
      name: target,
      kind: 'ssh',
      host,
      port: Number(port),
      user: 'ada',
      auth: { method: 'privateKey', privateKeyPath: KEY }
    };
    const tab = new Tab();
    connection.openMonitor('m', config, 1, tab);
    await tab.until(() => tab.of('monitor-sample').length >= 2, 'samples');

    const info = tab.of('monitor-info')[0].info;
    expect(info.os).toMatch(/Ubuntu 18\.04|Alpine/);
    const sample = tab.of('monitor-sample').at(-1)!.sample;
    expect(sample.memory.total).toBeGreaterThan(0);
    expect(sample.disks.find(d => d.mount === '/')).toBeTruthy();
    // sshd is there with its user and command line, not the collector's helpers.
    const commands = sample.processes.map(p => p.command);
    expect(commands.some(c => c.includes('sshd'))).toBe(true);
    expect(commands.some(c => /^(find|awk|cut|sleep)\b/.test(c))).toBe(false);
    expect(sample.processes.every(p => p.rss >= 0 && p.cpu >= 0)).toBe(true);
  });
});
