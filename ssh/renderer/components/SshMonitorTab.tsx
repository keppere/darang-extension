import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { SshMonitorInfo, SshMonitorProcess, SshMonitorSample } from '@ext/ssh/shared/types';
import type { SshTab } from '../sshTabs';
import { useSshStore } from '../ssh.store';
import { useSettingsStore } from '@host/renderer/settings';
import { Button, SegmentedControl } from '@host/renderer/ui';
import { InsightsChart } from '@host/renderer/ui';
import { isSessionEnded, useSshSession } from '../useSshSession';
import { level, longBytes, percent, rate, shortBytes, uptime } from '../monitorFormat';
import { SshPromptDialog } from './SshPromptDialog';

interface Props {
  tab: SshTab;
  isActive: boolean;
}

/** Samples the chart keeps — the worker keeps five minutes, the chart shows the last 60. */
const CHART_POINTS = 60;
/** Process rows shown. */
const PROCESS_ROWS = 12;

const LEVEL_TEXT = { ok: 'text-success', high: 'text-warning', critical: 'text-error' } as const;
const LEVEL_BAR = { ok: 'bg-success', high: 'bg-warning', critical: 'bg-error' } as const;

/**
 * A server's resources, live: CPU, memory, disk, the busiest processes and
 * network throughput. One per host — the data comes from the host's
 * ssh-worker (extensions/ssh/main/monitor/), which keeps sampling while the tab is in
 * the background so the chart has no gaps.
 */
export default function SshMonitorTab({ tab }: Props) {
  const host = useSshStore(s => s.hosts.find(h => h.id === tab.sshHostId));
  const interval = useSettingsStore(s => s.sshMonitorInterval);
  const [info, setInfo] = useState<SshMonitorInfo | null>(null);
  const [samples, setSamples] = useState<SshMonitorSample[]>([]);
  const [problem, setProblem] = useState<{ message: string; unsupported?: boolean } | null>(null);
  const [sortBy, setSortBy] = useState<'cpu' | 'mem'>('cpu');

  const session = useSshSession({
    tab,
    kind: 'monitor',
    openWith: () => ({ intervalSec: Number(useSettingsStore.getState().sshMonitorInterval) }),
    // A reattached monitor may have run at an interval changed since.
    onBound: port => port.postMessage({ t: 'monitor-interval', seconds: Number(interval) }),
    onMessage: msg => {
      switch (msg.t) {
        case 'monitor-info':
          setInfo(msg.info);
          setProblem(null);
          return;
        case 'monitor-history':
          setSamples(msg.samples.slice(-CHART_POINTS));
          return;
        case 'monitor-sample':
          setSamples(s => [...s.slice(-(CHART_POINTS - 1)), msg.sample]);
          return;
        case 'monitor-error':
          setProblem({ message: msg.message, unsupported: msg.unsupported });
          return;
        default:
          return;
      }
    }
  });
  const { status, prompts, start, restart, post } = session;

  // Open (or reattach) once, when the tab mounts.
  const startSession = useEffectEvent(() => start());
  useEffect(() => {
    void startSession();
  }, [tab.id]);

  // A new refresh interval reaches a running monitor at once.
  useEffect(() => {
    post({ t: 'monitor-interval', seconds: Number(interval) });
  }, [interval, post]);

  const latest = samples.at(-1);
  const hostName = host?.name ?? 'this host';

  const processes = useMemo(() => {
    if (!latest) return [];
    const key: keyof SshMonitorProcess = sortBy === 'cpu' ? 'cpu' : 'rss';
    return [...latest.processes].sort((a, b) => b[key] - a[key]).slice(0, PROCESS_ROWS);
  }, [latest, sortBy]);

  const chart = useMemo(
    () => samples.map(s => ({ timestamp: s.at, netRx: s.net.rxRate, netTx: s.net.txRate })),
    [samples]
  );

  const ended = isSessionEnded(status);
  const connecting = status.state === 'starting' || status.state === 'connecting';

  return (
    <div
      className="bg-bg-app text-text-primary flex h-full w-full flex-col overflow-y-auto"
      data-testid="ssh-monitor"
    >
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-3 p-4">
        {/* ── Header: the system, and how long it has been up. */}
        <div className="border-border-subtle flex flex-wrap items-center gap-2 border-b pb-3 text-xs">
          <span className="text-success font-bold tracking-wider uppercase">
            {info?.kernel.split(' ')[0] ?? 'Server'}
          </span>
          {info && (
            <>
              <span className="text-text-secondary font-mono">
                {info.kernel.split(' ').slice(1).join(' ')}
              </span>
              {info.arch && (
                <span className="bg-bg-hover text-text-muted rounded px-1.5 py-0.5 font-mono text-[10px]">
                  {info.arch}
                </span>
              )}
              {info.os && (
                <>
                  <span className="text-text-disabled">·</span>
                  <span className="font-semibold">{info.os}</span>
                </>
              )}
              <span className="text-text-muted">· {info.cpus} CPU</span>
            </>
          )}
          <span className="flex-1" />
          {latest && (
            <span className="flex items-center gap-1.5">
              <span className="bg-success h-1.5 w-1.5 rounded-full" />
              <span className="text-text-muted">Up</span>
              <span className="font-semibold">{uptime(latest.uptimeSec)}</span>
            </span>
          )}
        </div>

        {connecting && <Notice>Connecting to {hostName}…</Notice>}
        {status.state === 'authenticating' && <Notice>Logging in to {hostName}…</Notice>}
        {problem && (
          <Notice tone={problem.unsupported ? 'muted' : 'error'}>
            {problem.message}
            {problem.unsupported &&
              ' It reads /proc, which macOS, BSD and most network gear don’t have.'}
          </Notice>
        )}
        {ended && (
          <Notice tone="error">
            <span className="flex-1">
              {status.state === 'error' ? status.message : (status.reason ?? 'Disconnected.')}
            </span>
            <Button size="sm" variant="primary" onClick={restart}>
              Reconnect
            </Button>
          </Notice>
        )}
        {!ended && !problem && info && !latest && <Notice>Taking the first readings…</Notice>}

        {latest && (
          <>
            {/* ── CPU, memory, disk. */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <UsageCard
                title="CPU"
                value={latest.cpu.total}
                headline={percent(latest.cpu.total)}
                detail={`user ${percent(latest.cpu.user)} · sys ${percent(latest.cpu.system)} · iowait ${percent(latest.cpu.iowait)}`}
                footnote={`load ${latest.load.map(l => l.toFixed(2)).join('  ')}`}
              />
              <UsageCard
                title="Memory"
                value={pct(latest.memory.used, latest.memory.total)}
                headline={`${shortBytes(latest.memory.used)} / ${shortBytes(latest.memory.total)}`}
                detail={
                  latest.swap.total > 0
                    ? `swap ${shortBytes(latest.swap.used)} / ${shortBytes(latest.swap.total)}`
                    : 'no swap'
                }
              />
              <DiskCard sample={latest} />
            </div>

            {/* ── Top processes. */}
            <section className="border-border bg-bg-panel rounded-lg border">
              <div className="flex items-center gap-2 px-4 pt-3 pb-2">
                <h3 className="text-text-muted flex-1 text-[11px] font-semibold tracking-wider uppercase">
                  Top processes
                </h3>
                <SegmentedControl
                  size="sm"
                  ariaLabel="Sort processes by"
                  value={sortBy}
                  onChange={setSortBy}
                  options={[
                    { value: 'cpu', label: 'CPU' },
                    { value: 'mem', label: 'MEM' }
                  ]}
                />
              </div>
              <table className="w-full table-fixed text-xs">
                <thead className="text-text-muted text-left text-[10px] tracking-wider uppercase">
                  <tr className="border-border-subtle border-b">
                    <th className="w-[80px] px-4 py-2 font-semibold">PID</th>
                    <th className="w-[110px] px-2 py-2 font-semibold">User</th>
                    <th className="w-[70px] px-2 py-2 text-right font-semibold">CPU%</th>
                    <th className="w-[70px] px-2 py-2 text-right font-semibold">MEM%</th>
                    <th className="w-[90px] px-2 py-2 text-right font-semibold">RSS</th>
                    <th className="px-4 py-2 font-semibold">Command</th>
                  </tr>
                </thead>
                <tbody>
                  {processes.map(p => (
                    <tr
                      key={p.pid}
                      className="border-border-subtle hover:bg-bg-hover border-b last:border-0"
                    >
                      <td className="px-4 py-1.5 font-mono">{p.pid}</td>
                      <td className="truncate px-2 py-1.5" title={p.user}>
                        {p.user}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">{p.cpu.toFixed(1)}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{p.mem.toFixed(1)}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{longBytes(p.rss)}</td>
                      <td
                        className="text-text-secondary truncate px-4 py-1.5 font-mono"
                        title={p.command}
                      >
                        {p.command}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            {/* ── Network. */}
            <section className="border-border bg-bg-panel rounded-lg border px-4 pt-3 pb-2">
              <h3 className="text-text-muted text-[11px] font-semibold tracking-wider uppercase">
                Network
              </h3>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-xs">
                <span className="text-text-muted">Now</span>
                <span className="text-success font-mono">↓ {rate(latest.net.rxRate)}</span>
                <span className="text-accent font-mono">↑ {rate(latest.net.txRate)}</span>
                <span className="flex-1" />
                <span className="text-text-muted">
                  Since boot: ↓ {longBytes(latest.net.rxTotal)} ↑ {longBytes(latest.net.txTotal)}
                </span>
              </div>
              <div className="mt-2 h-[170px]">
                <InsightsChart
                  data={chart}
                  series={[
                    { key: 'netRx', label: 'Received', color: 'var(--color-success)' },
                    { key: 'netTx', label: 'Sent', color: 'var(--color-accent)' }
                  ]}
                  formatValue={rate}
                />
              </div>
            </section>
          </>
        )}
      </div>

      {prompts[0] && (
        <SshPromptDialog
          key={prompts[0].promptId}
          prompt={prompts[0].prompt}
          onAnswer={reply => session.answer(prompts[0].promptId, reply)}
        />
      )}
    </div>
  );
}

const pct = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);

function Notice({
  children,
  tone = 'muted'
}: {
  children: React.ReactNode;
  tone?: 'muted' | 'error';
}) {
  return (
    <div
      className={`border-border bg-bg-panel flex items-center gap-3 rounded-lg border px-4 py-3 text-xs ${
        tone === 'error' ? 'text-error' : 'text-text-muted'
      }`}
    >
      {children}
    </div>
  );
}

function UsageCard({
  title,
  value,
  headline,
  detail,
  footnote
}: {
  title: string;
  /** 0–100, drives the bar and the colour. */
  value: number;
  headline: string;
  detail: string;
  footnote?: string;
}) {
  const grade = level(value);
  return (
    <section
      className="border-border bg-bg-panel flex flex-col gap-2 rounded-lg border px-4 py-3"
      aria-label={`${title} ${percent(value)}`}
    >
      <div className="flex items-baseline">
        <h3 className="text-text-muted flex-1 text-[11px] font-semibold tracking-wider uppercase">
          {title}
        </h3>
        <span className={`font-mono text-sm font-semibold ${LEVEL_TEXT[grade]}`}>
          {percent(value)}
        </span>
      </div>
      <span className="font-mono text-xs">{headline}</span>
      <div
        className="bg-bg-hover h-1.5 overflow-hidden rounded-full"
        role="progressbar"
        aria-valuenow={Math.round(value)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={title}
      >
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${LEVEL_BAR[grade]}`}
          style={{ width: `${Math.min(100, value)}%` }}
        />
      </div>
      <span className="text-text-muted text-[11px]">{detail}</span>
      {footnote && <span className="text-text-muted font-mono text-[10px]">{footnote}</span>}
    </section>
  );
}

function DiskCard({ sample }: { sample: SshMonitorSample }) {
  const [root, ...others] = sample.disks;
  if (!root) {
    return <UsageCard title="Disk" value={0} headline="—" detail="No filesystems reported" />;
  }
  return (
    <UsageCard
      title={root.mount === '/' ? 'Disk' : `Disk ${root.mount}`}
      value={pct(root.used, root.total)}
      headline={`${shortBytes(root.used)} / ${shortBytes(root.total)} · ${shortBytes(root.available)} free`}
      detail={root.filesystem}
      footnote={
        others.length
          ? others.map(d => `${d.mount} ${Math.round(pct(d.used, d.total))}%`).join('  ')
          : undefined
      }
    />
  );
}
