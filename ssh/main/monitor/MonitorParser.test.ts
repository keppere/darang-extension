import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { execFileSync, spawn } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { MonitorParser, type MonitorEvent } from './MonitorParser';
import { clampInterval, monitorScript, PS_AWK } from './monitorScript';

/** Real output of the Monitor script (3 samples, 1 s apart), captured over SSH. */
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

function run(text: string, chunk = 97): MonitorEvent[] {
  const parser = new MonitorParser();
  const events: MonitorEvent[] = [];
  // Odd-sized chunks: sections arrive split anywhere, as they do off a channel.
  for (let i = 0; i < text.length; i += chunk)
    events.push(...parser.push(text.slice(i, i + chunk)));
  return events;
}

const samples = (events: MonitorEvent[]) =>
  events.flatMap(e => (e.kind === 'sample' ? [e.sample] : []));

describe('MonitorParser on real servers', () => {
  it.each([
    ['ubuntu-18.04.txt', 'Ubuntu 18.04.6 LTS'],
    ['alpine-3.22.txt', 'Alpine Linux v3.22']
  ])('%s: info once, then a sample per reading after the first', (file, os) => {
    const events = run(fixture(file));
    const info = events.find(e => e.kind === 'info');
    expect(info?.kind === 'info' && info.info.os).toBe(os);
    expect(info?.kind === 'info' && info.info.kernel).toMatch(/^Linux \d/);
    expect(info?.kind === 'info' && info.info.cpus).toBeGreaterThan(0);
    // Three readings: the first only primes the deltas.
    const got = samples(events);
    expect(got).toHaveLength(2);
    for (const s of got) {
      expect(s.cpu.total).toBeGreaterThanOrEqual(0);
      expect(s.cpu.total).toBeLessThanOrEqual(100);
      expect(s.memory.total).toBeGreaterThan(s.memory.used);
      expect(s.uptimeSec).toBeGreaterThan(0);
      expect(s.load).toHaveLength(3);
      expect(s.disks[0].mount).toBe('/');
      expect(s.net.rxTotal).toBeGreaterThan(0);
    }
  });

  it('attributes CPU to the busy process, in top’s units, with its command line', () => {
    const [, second] = samples(run(fixture('ubuntu-18.04.txt')));
    const busy = second.processes[0];
    expect(busy.command).toBe('bash -c while :; do :; done');
    expect(busy.user).toBe('ada');
    // One spinning process is about one core's worth.
    expect(busy.cpu).toBeGreaterThan(50);
    expect(busy.cpu).toBeLessThan(120);
  });

  it('reports resident memory in bytes, not pages', () => {
    const [s] = samples(run(fixture('ubuntu-18.04.txt')));
    const sshd = s.processes.find(p => p.pid === 1)!;
    // 1328 pages × 4096 — a few MB, not a few KB.
    expect(sshd.rss).toBe(1328 * 4096);
  });

  it('leaves out the Monitor script and the helpers it runs', () => {
    for (const file of ['ubuntu-18.04.txt', 'alpine-3.22.txt']) {
      const commands = samples(run(fixture(file))).flatMap(s => s.processes.map(p => p.command));
      expect(commands.some(c => /^(find|awk|ps|cut|sleep)\b/.test(c) || c === 'sh -s')).toBe(false);
    }
  });

  it('gives every listed process a command, also the ones born after the last ps', () => {
    for (const file of ['ubuntu-18.04.txt', 'alpine-3.22.txt']) {
      const processes = samples(run(fixture(file))).flatMap(s => s.processes);
      expect(processes.length).toBeGreaterThan(0);
      expect(processes.filter(p => p.command === '')).toEqual([]);
    }
  });

  it('shows no leftover of the df it runs on busybox', () => {
    const commands = samples(run(fixture('alpine-3.22.txt'))).flatMap(s =>
      s.processes.map(p => p.command)
    );
    expect(commands).not.toContain('timeout');
  });

  it('lists each real disk once, not every bind-mounted file of a container', () => {
    const [s] = samples(run(fixture('alpine-3.22.txt')));
    const mounts = s.disks.map(d => d.mount);
    expect(mounts).not.toContain('/etc/hosts');
    expect(mounts).not.toContain('/dev/shm');
    expect(new Set(s.disks.map(d => d.filesystem)).size).toBe(s.disks.length);
  });

  it('says so when the server is not Linux', () => {
    expect(run('@@UNSUPPORTED\n')).toEqual([{ kind: 'unsupported' }]);
  });

  it('reads process fields after the last ") ", whatever the command name holds', () => {
    const parser = new MonitorParser();
    const head = '@@INFO\n1\nLinux 6.1.0 x86_64\nDebian\n2\n4096\n100\n';
    const reading = (busy: number, cpuTotal: number) =>
      `@@S\n10.0 5.0\n0.1 0.2 0.3 1/1 1\n@@CPU\ncpu  ${cpuTotal} 0 0 0 0 0 0 0 0 0\n` +
      `@@MEM\nMemTotal: 1000 kB\nMemAvailable: 500 kB\n@@NET\n@@DF\n@@PS\n42 7 ${busy} 0 10\n` +
      `@@PSX\n   42 bob      my (weird) app\n@@E\n`;
    parser.push(head + reading(0, 1000));
    const [event] = parser.push(reading(100, 1200));
    expect(event.kind === 'sample' && event.sample.processes[0]).toMatchObject({
      pid: 42,
      user: 'bob',
      command: 'my (weird) app',
      // 100 ticks of one process over 200 jiffies across 2 CPUs = 100 per core → 100 %.
      cpu: 100
    });
  });
});

describe('MonitorParser, odd remote output', () => {
  const head = '@@INFO\n1000\nLinux 6.1.0 x86_64\nDebian\n1\n4096\n100\n';
  const reading = (psx: string) =>
    `@@S\n10.0 5.0\n0.1 0.2 0.3 1/1 1\n@@CPU\ncpu  1000 0 0 0 0 0 0 0 0 0\n` +
    `@@MEM\nMemTotal: 1000 kB\n@@NET\n@@DF\n@@PS\n42 7 0 0 10\n${psx}@@E\n`;

  it('only ends a reading at a line that is just "@@E"', () => {
    const parser = new MonitorParser();
    parser.push(head + reading('@@PSX\n   42 bob      echo @@E\n'));
    const [event] = parser.push(reading('').replace('cpu  1000', 'cpu  2000'));
    expect(event.kind === 'sample' && event.sample.processes[0].command).toBe('echo @@E');
  });

  it('names a process from its /proc comm until ps has listed it', () => {
    const parser = new MonitorParser();
    parser.push(head + reading('@@PSX\n   42 bob      app\n'));
    // ps runs every few samples: a process born since then has only its comm.
    const next = reading('').replace('cpu  1000', 'cpu  2000');
    const [event] = parser.push(
      next.replace('@@PS\n42 7 0 0 10\n', '@@PS\n42 7 0 0 10 app\n77 1 0 0 120 time out\n')
    );
    const processes = event.kind === 'sample' ? event.sample.processes : [];
    expect(processes.find(p => p.pid === 77)).toMatchObject({ user: '', command: 'time out' });
    expect(processes.find(p => p.pid === 42)).toMatchObject({ user: 'bob', command: 'app' });
  });

  it('keeps the names it had when ps comes back empty', () => {
    const parser = new MonitorParser();
    parser.push(head + reading('@@PSX\n   42 bob      app\n'));
    const [event] = parser.push(reading('@@PSX\n').replace('cpu  1000', 'cpu  2000'));
    expect(event.kind === 'sample' && event.sample.processes[0].user).toBe('bob');
  });
});

describe.runIf(process.platform === 'linux')('the script’s awk, on a real process', () => {
  it('counts fields after the last ") ", whatever the process is called', async () => {
    // A process whose name (comm) holds both ") " and "(", as any binary may.
    const dir = mkdtempSync(join(tmpdir(), 'darang-comm-'));
    const odd = join(dir, 'a) b (c');
    // sh, not sleep: coreutils' sleep can be a multicall binary that refuses
    // to run under another name. `; :` keeps sh from exec'ing into sleep.
    copyFileSync('/bin/sh', odd);
    execFileSync('chmod', ['+x', odd]);
    const child = spawn(odd, ['-c', 'sleep 5; :']);
    try {
      await new Promise(r => setTimeout(r, 100));
      const line = execFileSync('sh', ['-c', `cat /proc/${child.pid}/stat | awk '${PS_AWK}'`])
        .toString()
        .trim();
      const [pid, ppid, utime, stime, rss] = line.split(' ').map(Number);
      expect(pid).toBe(child.pid);
      expect(ppid).toBe(process.pid);
      expect(utime).toBeGreaterThanOrEqual(0);
      expect(stime).toBeGreaterThanOrEqual(0);
      expect(rss).toBeGreaterThan(0);
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.runIf(process.platform === 'linux')('monitorScript, run on a real shell', () => {
  /** Runs the script until its first sample ends; `timeout` is the stand-in in a private PATH. */
  async function runOneSample(timeoutStandIn: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'darang-timeout-'));
    const calls = join(dir, 'calls');
    writeFileSync(join(dir, 'timeout'), timeoutStandIn.replaceAll('$CALLS', calls), {
      mode: 0o755
    });
    const shell = spawn('sh', ['-s'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      detached: true
    });
    try {
      let out = '';
      await new Promise<void>((resolve, reject) => {
        shell.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          if (out.includes('\n@@E\n')) resolve();
        });
        shell.once('error', reject);
        shell.once('close', () => resolve());
        shell.stdin.end(monitorScript(1));
      });
      return existsSync(calls) ? readFileSync(calls, 'utf8') : '';
    } finally {
      process.kill(-shell.pid!, 'SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // busybox `timeout` leaves a watcher behind, re-parented to init, that outlives the
  // sample and shows up in the next one as a process nobody can name.
  it('does not run df under a `timeout` that is not coreutils’', async () => {
    const busybox =
      '#!/bin/sh\nif [ "$1" = --version ]; then exit 1; fi\necho "$@" >> $CALLS\nshift\nexec "$@"\n';
    expect(await runOneSample(busybox)).toBe('');
  });

  it('keeps df under coreutils’ `timeout`, for a stalled mount', async () => {
    const coreutils =
      '#!/bin/sh\nif [ "$1" = --version ]; then echo "timeout (GNU coreutils) 9.4"; exit 0; fi\necho "$@" >> $CALLS\nshift\nexec "$@"\n';
    expect(await runOneSample(coreutils)).toMatch(/^2 df -kPl$/m);
  });
});

describe('monitorScript', () => {
  it('only ever substitutes a whole number of seconds from 1 to 60', () => {
    expect(clampInterval('5; rm -rf /')).toBe(2);
    expect(clampInterval(0)).toBe(1);
    expect(clampInterval(3600)).toBe(60);
    expect(monitorScript(2.4)).toContain('sleep 2\n');
  });
});
