import { describe, expect, it } from 'vitest';
import { podsMsResult, singleMsResult, withSpecLimits } from './msSeries';

const r = (at: number, cpuMilli: number, memoryBytes: number) => ({ at, cpuMilli, memoryBytes });

describe('singleMsResult', () => {
  it('turns readings into cores and bytes, and wants two points in range', () => {
    const readings = [r(1000, 250, 100), r(2000, 500, 200), r(3000, 1500, 300)];
    const out = singleMsResult(readings, 10_000)!;
    expect(out).toMatchObject({
      available: true,
      source: 'metrics-server',
      times: [1000, 2000, 3000]
    });
    expect(out.series['cpu.usage']).toEqual([0.25, 0.5, 1.5]);
    expect(out.series['memory.usage']).toEqual([100, 200, 300]);
    expect(out.readAt).toBe(3000);

    // Only the newest reading is in a 500 ms window: not enough for a line.
    expect(singleMsResult(readings, 500)).toBeNull();
    expect(singleMsResult([], 10_000)).toBeNull();
  });
});

describe('podsMsResult', () => {
  const pods = [
    { name: 'a', readings: [r(1, 100, 10), r(2, 100, 10)] },
    { name: 'b', readings: [r(1, 300, 30), r(2, 500, 50)] }
  ];

  it('sums the pods and gives each its own series, biggest first', () => {
    const out = podsMsResult(pods, 1000)!;
    expect(out.series['cpu.usage']).toEqual([0.4, 0.6]);
    expect(Object.keys(out.perPod!.cpu!)).toEqual(['b', 'a']);
    expect(out.perPod!.cpu!.b).toEqual([0.3, 0.5]);
    expect(out.perPod!.memory!.a).toEqual([10, 10]);
  });

  it('keeps the 7 busiest of more than 8 pods and folds the rest into others; a pod missing a point leaves a gap', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({
      name: `p${String(i).padStart(2, '0')}`,
      readings: i === 13 ? [r(2, 1, 1)] : [r(1, 100 + i, 1), r(2, 100 + i, 1)]
    }));
    const out = podsMsResult(many, 1000)!;
    const names = Object.keys(out.perPod!.cpu!);
    expect(names).toHaveLength(8);
    expect(names).toContain('others');
    expect(out.perPod!.cpu!.others).toHaveLength(2);
    // p13 has no reading at the first time: a gap, not a zero.
    const p13 = podsMsResult([many[13], many[12]], 1000)!;
    expect(p13.perPod!.cpu!.p13).toEqual([null, 0.001]);
  });

  it('has nothing to stack for one pod, and nothing at all without two points', () => {
    expect(podsMsResult([pods[0]], 1000)!.perPod).toBeUndefined();
    expect(podsMsResult([{ name: 'x', readings: [r(1, 1, 1)] }], 1000)).toBeNull();
  });
});

describe('withSpecLimits', () => {
  const base = singleMsResult([r(1, 100, 1), r(2, 100, 1)], 1000)!;

  it('draws the spec requests and limits where the source gave none', () => {
    const out = withSpecLimits(base, {
      cpuRequest: 0.5,
      cpuLimit: 1,
      memoryRequest: 128,
      memoryLimit: 256
    })!;
    expect(out.series['cpu.requests']).toEqual([0.5, 0.5]);
    expect(out.series['cpu.limits']).toEqual([1, 1]);
    expect(out.series['memory.requests']).toEqual([128 * 1048576, 128 * 1048576]);
  });

  it('keeps what the source did give', () => {
    const given = { ...base, series: { ...base.series, 'cpu.requests': [0.2, 0.2] } };
    expect(withSpecLimits(given, { cpuRequest: 0.5 })!.series['cpu.requests']).toEqual([0.2, 0.2]);
    expect(withSpecLimits(null, { cpuRequest: 1 })).toBeNull();
  });
});
