// ──────────────────────────────────────────────
// Turns the Monitor script's output (monitorScript.ts) into samples.
//
// Pure and stateful: CPU %, per-process CPU and network rates are deltas
// between consecutive samples, so the parser remembers the last reading. Its
// input is remote text — every number is checked, and a malformed section
// only costs that reading.
// ──────────────────────────────────────────────

import type {
  SshMonitorDisk,
  SshMonitorInfo,
  SshMonitorProcess,
  SshMonitorSample
} from '@ext/ssh/shared/types';

export type MonitorEvent =
  | { kind: 'info'; info: SshMonitorInfo }
  | { kind: 'sample'; sample: SshMonitorSample }
  | { kind: 'unsupported' };

/** Rows sent per ranking; the table shows the top of whichever is chosen. */
export const TOP_PROCESSES = 25;

/** Filesystems that aren't storage: never shown as disks. */
const PSEUDO_FS = new Set([
  'tmpfs',
  'devtmpfs',
  'shm',
  'udev',
  'none',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'overlay',
  'squashfs',
  'efivarfs'
]);

/** Files a container runtime bind-mounts in (Docker, Podman, Kubernetes) — not disks. */
const INJECTED_FILES = new Set(['/etc/hosts', '/etc/hostname', '/etc/resolv.conf']);

/** Past this much unterminated output, the stream is not the Monitor script's. */
const MAX_BUFFER = 4 * 1024 * 1024;

interface CpuTimes {
  total: number;
  idle: number;
  iowait: number;
  user: number;
  system: number;
}

/** One line of the script's `@@PS` section. `ticks` is utime + stime; `rssPages` is in pages. */
interface ProcessRow {
  pid: number;
  ppid: number;
  ticks: number;
  rssPages: number;
  /** The kernel's name for the process, for the one `ps` has not listed yet. */
  comm: string;
}

const num = (s: string | undefined): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

function readProcessRow(line: string): ProcessRow | null {
  const [pid, ppid, utime, stime, rssPages, ...comm] = line.split(' ');
  if (rssPages === undefined) return null;
  const row = {
    pid: num(pid),
    ppid: num(ppid),
    ticks: num(utime) + num(stime),
    rssPages: num(rssPages),
    comm: comm.join(' ')
  };
  return row.pid > 0 ? row : null;
}

export class MonitorParser {
  private buffer = '';
  private info: SshMonitorInfo | null = null;
  private selfPid = -1;
  private pageSize = 4096;
  private clockTicks = 100;
  private lastCpu: CpuTimes | null = null;
  private lastNet: { rx: number; tx: number } | null = null;
  private lastTicks = new Map<number, number>();
  /** pid → user and command line, from the last `ps` block. */
  private names = new Map<number, { user: string; command: string }>();

  /** Feed stdout; returns whatever became complete. */
  push(chunk: string): MonitorEvent[] {
    this.buffer += chunk;
    const events: MonitorEvent[] = [];

    if (!this.info) {
      if (this.buffer.includes('@@UNSUPPORTED')) {
        this.buffer = '';
        return [{ kind: 'unsupported' }];
      }
      const start = this.buffer.indexOf('@@INFO\n');
      const end = this.buffer.indexOf('@@S\n');
      if (start < 0 || end < 0) return this.overflow(events);
      this.info = this.parseInfo(this.buffer.slice(start + 7, end));
      this.buffer = this.buffer.slice(end);
      events.push({ kind: 'info', info: this.info });
    }

    for (;;) {
      // A whole line only: a process's command line may end in "@@E" too.
      const end = this.buffer.indexOf('\n@@E\n');
      if (end < 0) break;
      const block = this.buffer.slice(0, end + 1);
      this.buffer = this.buffer.slice(end + 5);
      const sample = this.parseSample(block);
      if (sample) events.push({ kind: 'sample', sample });
    }
    return this.overflow(events);
  }

  private overflow(events: MonitorEvent[]): MonitorEvent[] {
    if (this.buffer.length > MAX_BUFFER) this.buffer = '';
    return events;
  }

  private parseInfo(text: string): SshMonitorInfo {
    const [pid, uname = '', os = '', cpus, pageSize, clockTicks] = text.split('\n');
    this.selfPid = Math.trunc(num(pid)) || -1;
    this.pageSize = num(pageSize) || 4096;
    this.clockTicks = num(clockTicks) || 100;
    const [system = '', kernel = '', arch = ''] = uname.trim().split(/\s+/);
    return {
      kernel: `${system} ${kernel}`.trim(),
      arch,
      os: os.trim(),
      cpus: Math.max(1, Math.trunc(num(cpus)))
    };
  }

  /** Splits one `@@S … ` block into its sections, keyed by marker. */
  private sections(block: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    let current: string[] | null = null;
    for (const line of block.split('\n')) {
      if (/^@@[A-Z]+$/.test(line)) {
        current = [];
        out.set(line.slice(2), current);
      } else if (current && line) current.push(line);
    }
    return out;
  }

  /**
   * One reading. The first has nothing to take deltas against — it only
   * primes the parser — so it returns null; so does a block too broken to use.
   */
  private parseSample(block: string): SshMonitorSample | null {
    const s = this.sections(block);
    const cpu = this.readCpu(s.get('CPU')?.[0]);
    if (!cpu) return null;
    const meminfo = this.readMeminfo(s.get('MEM') ?? []);
    const net = this.readNet(s.get('NET') ?? []);
    const cpus = this.info?.cpus ?? 1;

    if (s.has('PSX')) this.readNames(s.get('PSX') ?? []);
    const procs = withoutSubtree(
      (s.get('PS') ?? []).flatMap(line => readProcessRow(line) ?? []),
      this.selfPid
    );

    const last = this.lastCpu;
    const lastNet = this.lastNet;
    const lastTicks = this.lastTicks;
    this.lastCpu = cpu;
    this.lastNet = net;
    this.lastTicks = new Map(procs.map(p => [p.pid, p.ticks]));
    // Names of processes that are gone are gone too.
    for (const pid of this.names.keys()) if (!this.lastTicks.has(pid)) this.names.delete(pid);
    if (!last || !lastNet) return null;

    const dTotal = cpu.total - last.total;
    if (dTotal <= 0) return null;
    const pct = (d: number) => Math.min(100, Math.max(0, (d / dTotal) * 100));
    // Jiffies per CPU in this interval — one core's worth of time.
    const perCore = dTotal / cpus;
    const seconds = perCore / this.clockTicks;

    const memTotal = meminfo.MemTotal ?? 0;
    const memAvailable =
      meminfo.MemAvailable ??
      (meminfo.MemFree ?? 0) + (meminfo.Buffers ?? 0) + (meminfo.Cached ?? 0);

    const processes: SshMonitorProcess[] = procs.map(({ pid, ticks, rssPages, comm }) => {
      const before = lastTicks.get(pid);
      const rss = rssPages * this.pageSize;
      const name = this.names.get(pid);
      return {
        pid,
        user: name?.user ?? '',
        command: name?.command ?? comm,
        cpu: before === undefined ? 0 : Math.max(0, ((ticks - before) / perCore) * 100),
        mem: memTotal > 0 ? (rss / memTotal) * 100 : 0,
        rss
      };
    });

    const [uptime, , load1, load5, load15] = (s.get('S') ?? []).join(' ').split(/\s+/).map(num);
    return {
      at: Date.now(),
      uptimeSec: uptime,
      load: [load1, load5, load15],
      cpu: {
        total: pct(dTotal - (cpu.idle - last.idle) - (cpu.iowait - last.iowait)),
        user: pct(cpu.user - last.user),
        system: pct(cpu.system - last.system),
        iowait: pct(cpu.iowait - last.iowait)
      },
      memory: { total: memTotal, used: Math.max(0, memTotal - memAvailable) },
      swap: {
        total: meminfo.SwapTotal ?? 0,
        used: Math.max(0, (meminfo.SwapTotal ?? 0) - (meminfo.SwapFree ?? 0))
      },
      disks: this.readDisks(s.get('DF') ?? []),
      net: {
        rxRate: seconds > 0 ? Math.max(0, (net.rx - lastNet.rx) / seconds) : 0,
        txRate: seconds > 0 ? Math.max(0, (net.tx - lastNet.tx) / seconds) : 0,
        rxTotal: net.rx,
        txTotal: net.tx
      },
      processes: topProcesses(processes)
    };
  }

  /** `cpu  user nice system idle iowait irq softirq steal …` (guest time is already in user). */
  private readCpu(line: string | undefined): CpuTimes | null {
    if (!line?.startsWith('cpu ')) return null;
    const [user, nice, system, idle, iowait, irq, softirq, steal] = line
      .trim()
      .split(/\s+/)
      .slice(1)
      .map(num);
    const total = user + nice + system + idle + iowait + irq + softirq + steal;
    if (!(total > 0)) return null;
    return { total, idle, iowait, user: user + nice, system: system + irq + softirq };
  }

  /** meminfo in bytes (the file says kB). */
  private readMeminfo(lines: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const line of lines) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) out[m[1]] = num(m[2]) * 1024;
    }
    return out;
  }

  /** Bytes received and sent since boot, every interface but loopback. */
  private readNet(lines: string[]): { rx: number; tx: number } {
    let rx = 0;
    let tx = 0;
    for (const line of lines) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const iface = line.slice(0, colon).trim();
      if (iface === 'lo') continue;
      const f = line
        .slice(colon + 1)
        .trim()
        .split(/\s+/)
        .map(num);
      if (f.length < 9) continue;
      rx += f[0];
      tx += f[8];
    }
    return { rx, tx };
  }

  /**
   * Real filesystems from `df -kP`, once each: a container lists the same
   * device again for every file bind-mounted in (/etc/hosts…), so the
   * shortest mount point of each device stands for it.
   */
  private readDisks(lines: string[]): SshMonitorDisk[] {
    const byDevice = new Map<string, SshMonitorDisk>();
    for (const line of lines.slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 6) continue;
      const filesystem = f[0];
      const mount = f.slice(5).join(' ');
      const total = num(f[1]) * 1024;
      const isRoot = mount === '/';
      if (!isRoot && (PSEUDO_FS.has(filesystem) || INJECTED_FILES.has(mount) || total === 0)) {
        continue;
      }
      const disk = {
        filesystem,
        mount,
        total,
        used: num(f[2]) * 1024,
        available: num(f[3]) * 1024
      };
      const seen = byDevice.get(filesystem);
      if (!seen || isRoot || (seen.mount !== '/' && mount.length < seen.mount.length)) {
        byDevice.set(filesystem, disk);
      }
    }
    return [...byDevice.values()].sort((a, b) =>
      a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)
    );
  }

  private readNames(lines: string[]): void {
    // ps failed this time: keep the names from the last run.
    if (lines.length === 0) return;
    this.names.clear();
    for (const line of lines) {
      const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (m) this.names.set(Number(m[1]), { user: m[2], command: m[3] });
    }
  }
}

/**
 * Drop `root` and everything under it — the Monitor script and the find, awk
 * and ps it runs to take the reading shouldn't be in the reading.
 */
function withoutSubtree(procs: ProcessRow[], root: number): ProcessRow[] {
  // The script is never init; a pid that says so is not to be trusted.
  if (root <= 1) return procs;
  const children = new Map<number, number[]>();
  for (const { pid, ppid } of procs) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const gone = new Set<number>();
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    if (gone.has(pid)) continue;
    gone.add(pid);
    stack.push(...(children.get(pid) ?? []));
  }
  return procs.filter(({ pid }) => !gone.has(pid));
}

/** The busiest by CPU, then by memory — the rows either table ordering needs. */
function topProcesses(all: SshMonitorProcess[]): SshMonitorProcess[] {
  const byCpu = [...all].sort((a, b) => b.cpu - a.cpu || b.rss - a.rss).slice(0, TOP_PROCESSES);
  const byMem = [...all].sort((a, b) => b.rss - a.rss).slice(0, TOP_PROCESSES);
  const seen = new Set<number>();
  return [...byCpu, ...byMem].filter(p => !seen.has(p.pid) && seen.add(p.pid));
}
