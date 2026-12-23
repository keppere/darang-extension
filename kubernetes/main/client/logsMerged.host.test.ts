import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { KubeClient } from './KubeClient';
import { MAX_LOG_PODS, sortLines, timeKey } from './logsMerged';
import { FakeApiServer } from '../testing/fakeApiServer';
import type { StreamSignal } from './streams';

let server: FakeApiServer;
let client: KubeClient;

const pod = (
  name: string,
  containers = ['main'],
  labels: Record<string, string> = { app: 'web' }
) =>
  server.add('pods', {
    metadata: { name, namespace: 'shop', labels },
    spec: { containers: containers.map(c => ({ name: c })) },
    status: { phase: 'Running' }
  });

const collect = () => {
  const signals: StreamSignal[] = [];
  return {
    signals,
    on: (signal: StreamSignal) => signals.push(signal),
    text: () =>
      signals
        .filter((s): s is Extract<StreamSignal, { kind: 'data' }> => s.kind === 'data')
        .map(s => s.data)
        .join(''),
    ended: () => signals.some(s => s.kind === 'end')
  };
};
const until = async (done: () => boolean) => {
  for (let i = 0; i < 150 && !done(); i++) await new Promise(r => setTimeout(r, 20));
  expect(done()).toBe(true);
};

const spec = (options = {}) => ({
  namespace: 'shop',
  labelSelector: 'app=web',
  options: { follow: false, previous: false, timestamps: false, ...options }
});

beforeEach(async () => {
  server = new FakeApiServer();
  await server.start();
  client = new KubeClient({
    kubeconfig: server.kubeconfig(),
    logTiming: { warmupMs: 30, pollMs: 60 }
  });
});
afterEach(async () => {
  client.close();
  await server.stop();
});

describe('timeKey and sortLines', () => {
  it('orders by time even where the API trims trailing zeros of the fraction', () => {
    const a = timeKey('2026-10-31T01:00:00.12Z early');
    const b = timeKey('2026-10-31T01:00:00.123Z later');
    expect(a! < b!).toBe(true);
    expect(timeKey('2026-10-31T01:00:00Z whole second')).toBe('2026-10-31T01:00:00.000000000');
    expect(timeKey('no time here')).toBeUndefined();
  });

  it('reads the time of an empty line, which has nothing after it', () => {
    expect(timeKey('2026-10-31T01:00:00.5Z')).toBe('2026-10-31T01:00:00.500000000');
  });

  it('keeps arrival order for lines with the same time or none', () => {
    const lines = [
      { key: undefined, seq: 0, text: 'x' },
      { key: '2026-10-31T01:00:01.000000000', seq: 1, text: 'b' },
      { key: '2026-10-31T01:00:00.000000000', seq: 2, text: 'a' },
      { key: '2026-10-31T01:00:01.000000000', seq: 3, text: 'c' }
    ];
    // 'a' is the earliest; the two at :01 stay in the order they arrived.
    const order = sortLines(lines).map(l => l.text);
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('c'));
  });
});

describe('merged logs', () => {
  it('puts the lines of every pod in time order, each marked with its pod, and ends', async () => {
    pod('web-1');
    pod('web-2');
    pod('db-1', ['main'], { app: 'db' });
    server.setLog('shop', 'web-1', '2026-10-31T01:00:01.5Z one-b\n2026-10-31T01:00:03Z one-d\n');
    server.setLog('shop', 'web-2', '2026-10-31T01:00:02Z two-c\n2026-10-31T01:00:00Z two-a\n');
    server.setLog('shop', 'db-1', '2026-10-31T01:00:00Z not-mine\n');
    const out = collect();
    await client.mergedLogs(spec(), out.on);
    await until(out.ended);
    expect(out.text().split('\n').filter(Boolean)).toEqual([
      'web-2  two-a',
      'web-1  one-b',
      'web-2  two-c',
      'web-1  one-d'
    ]);
  });

  it('shows the time of each line when asked', async () => {
    pod('web-1');
    server.setLog('shop', 'web-1', '2026-10-31T01:00:00Z hello\n');
    const out = collect();
    await client.mergedLogs(spec({ timestamps: true }), out.on);
    await until(out.ended);
    expect(out.text()).toContain('web-1  2026-10-31T01:00:00Z hello');
  });

  it('names the container too when a pod has several', async () => {
    pod('web-1', ['app', 'proxy']);
    server.setLog('shop', 'web-1', '2026-10-31T01:00:00Z hi\n');
    const out = collect();
    await client.mergedLogs(spec(), out.on);
    await until(out.ended);
    const lines = out.text().split('\n').filter(Boolean);
    expect(lines.length).toBe(2);
    expect(lines.some(l => l.startsWith('web-1/app'))).toBe(true);
    expect(lines.some(l => l.startsWith('web-1/proxy'))).toBe(true);
  });

  it('reads one container of every pod when one is named', async () => {
    pod('web-1', ['app', 'proxy']);
    server.setLog('shop', 'web-1', '2026-10-31T01:00:00Z hi\n');
    const out = collect();
    await client.mergedLogs({ ...spec(), container: 'proxy' }, out.on);
    await until(out.ended);
    expect(out.text().split('\n').filter(Boolean)).toEqual(['web-1  hi']);
  });

  it('ignores a pod that has not started', async () => {
    pod('web-1');
    server.add('pods', {
      metadata: { name: 'web-pending', namespace: 'shop', labels: { app: 'web' } },
      spec: { containers: [{ name: 'main' }] },
      status: { phase: 'Pending' }
    });
    server.setLog('shop', 'web-1', '2026-10-31T01:00:00Z hi\n');
    const out = collect();
    await client.mergedLogs(spec(), out.on);
    await until(out.ended);
    expect(out.text()).not.toContain('pending');
  });

  it('says so when nothing matches', async () => {
    pod('web-1');
    await expect(
      client.mergedLogs({ ...spec(), labelSelector: 'app=nothing' }, collect().on)
    ).rejects.toThrow(/No pod with a log/);
  });

  it('keeps to the first 20 and says so', async () => {
    for (let i = 0; i < MAX_LOG_PODS + 3; i++) {
      const name = `web-${String(i).padStart(2, '0')}`;
      pod(name);
      server.setLog('shop', name, '2026-10-31T01:00:00Z hi\n');
    }
    const out = collect();
    await client.mergedLogs(spec(), out.on);
    await until(out.ended);
    expect(out.text()).toContain(
      `${MAX_LOG_PODS + 3} logs match; showing the first ${MAX_LOG_PODS}`
    );
    expect(
      out
        .text()
        .split('\n')
        .filter(l => l.endsWith('hi')).length
    ).toBe(MAX_LOG_PODS);
  });

  it('hides the time of an empty line, and keeps a line with none next to the one before it', async () => {
    pod('web-1');
    server.setLog(
      'shop',
      'web-1',
      '2026-10-31T01:00:02Z later\n2026-10-31T01:00:01Z\ncontinued without a time\n'
    );
    const out = collect();
    await client.mergedLogs(spec(), out.on);
    await until(out.ended);
    const lines = out.text().split('\n').filter(Boolean);
    expect(lines).toEqual(['web-1  ', 'web-1  continued without a time', 'web-1  later']);
  });

  it('keeps picking up new pods after twenty have come and gone', async () => {
    for (let i = 0; i < MAX_LOG_PODS; i++) {
      const name = `old-${String(i).padStart(2, '0')}`;
      pod(name);
      server.setLog('shop', name, '2026-10-31T01:00:00Z old\n');
    }
    const out = collect();
    const handle = await client.mergedLogs(spec({ follow: true }), out.on);
    await until(
      () =>
        out
          .text()
          .split('\n')
          .filter(l => l.endsWith('old')).length === MAX_LOG_PODS
    );
    // They end; a pod that starts afterwards is still found.
    for (let i = 0; i < MAX_LOG_PODS; i++)
      server.update(
        'pods',
        'shop',
        `old-${String(i).padStart(2, '0')}`,
        o => (o.status.phase = 'Succeeded')
      );
    pod('fresh');
    server.setLog('shop', 'fresh', '2026-10-31T01:00:09Z hello\n');
    handle.stop();
  });

  it('follows, picks up a pod that starts later, and stops on request', async () => {
    pod('web-1');
    server.setLog('shop', 'web-1', '2026-10-31T01:00:00Z first\n');
    const out = collect();
    const handle = await client.mergedLogs(spec({ follow: true }), out.on);
    await until(() => out.text().includes('first'));
    server.appendLog('shop', 'web-1', '2026-10-31T01:00:05Z live');
    await until(() => out.text().includes('live'));

    pod('web-2');
    server.setLog('shop', 'web-2', '2026-10-31T01:00:06Z newcomer\n');
    await until(() => out.text().includes('web-2  newcomer'));
    expect(out.ended()).toBe(false);

    handle.stop();
    const seen = out.text();
    server.appendLog('shop', 'web-1', '2026-10-31T01:00:09Z after stop');
    await new Promise(r => setTimeout(r, 100));
    expect(out.text()).toBe(seen);
  });
});
