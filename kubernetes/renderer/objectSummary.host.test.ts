import { describe, it, expect } from 'vitest';
import { summarizeObject } from './objectSummary';

describe('summarizeObject', () => {
  it('says what a pod is doing, and how its containers are', () => {
    const s = summarizeObject({
      kind: 'Pod',
      metadata: {
        name: 'p',
        namespace: 'a',
        labels: { app: 'api' },
        ownerReferences: [{ kind: 'ReplicaSet', name: 'rs' }]
      },
      spec: {
        nodeName: 'n1',
        containers: [
          { name: 'api', image: 'api:1' },
          { name: 'sidecar', image: 'envoy:2' }
        ]
      },
      status: {
        phase: 'Running',
        podIP: '10.0.0.4',
        containerStatuses: [
          { ready: true, restartCount: 1 },
          { ready: false, restartCount: 2 }
        ],
        conditions: [{ type: 'Ready', status: 'False', reason: 'ContainersNotReady' }]
      }
    });
    expect(s.state).toEqual({ text: 'Running', tone: 'ok' });
    expect(s.rows.find(r => r.label === 'Ready')!.value).toBe('1/2 containers');
    expect(s.rows.find(r => r.label === 'Restarts')!.value).toBe('3');
    expect(s.rows.filter(r => r.value.includes(':')).map(r => r.value)).toContain(
      'sidecar: envoy:2'
    );
    expect(s.labels).toEqual([['app', 'api']]);
    expect(s.owners).toEqual([{ kind: 'ReplicaSet', name: 'rs' }]);
    expect(s.conditions[0]).toMatchObject({ type: 'Ready', reason: 'ContainersNotReady' });
  });

  it('shows why a pod is not running as its state', () => {
    const s = summarizeObject({
      kind: 'Pod',
      metadata: {},
      status: {
        phase: 'Running',
        containerStatuses: [{ ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } }]
      }
    });
    expect(s.state).toEqual({ text: 'CrashLoopBackOff', tone: 'error' });
  });

  it('reads a deployment against what it wants', () => {
    const wanted = (ready: number) =>
      summarizeObject({
        kind: 'Deployment',
        metadata: {},
        spec: { replicas: 3 },
        status: { readyReplicas: ready }
      }).state;
    expect(wanted(3)).toEqual({ text: '3/3 ready', tone: 'ok' });
    expect(wanted(1)).toEqual({ text: '1/3 ready', tone: 'warn' });
    expect(wanted(0)).toEqual({ text: '0/3 ready', tone: 'error' });
  });

  it("lists a secret's keys and nothing it could leak", () => {
    const s = summarizeObject({
      kind: 'Secret',
      type: 'Opaque',
      metadata: { name: 's' },
      data: { password: '<redacted>', user: '<redacted>' }
    });
    expect(s.secretKeys).toEqual(['password', 'user']);
    expect(JSON.stringify(s)).not.toContain('hunter2');
  });

  it('summarises a service by its ports, and survives anything that is not an object', () => {
    const s = summarizeObject({
      kind: 'Service',
      metadata: {},
      spec: {
        type: 'ClusterIP',
        clusterIP: '10.1.1.1',
        ports: [{ name: 'pg', port: 5432, targetPort: 5432, protocol: 'TCP' }]
      }
    });
    expect(s.rows.find(r => r.label === 'Port')!.value).toBe('pg 5432→5432/TCP');
    expect(summarizeObject(null)).toEqual({ rows: [], labels: [], conditions: [], owners: [] });
    expect(summarizeObject('nope').rows).toEqual([]);
  });

  it('knows an unknown kind by what every object has', () => {
    const s = summarizeObject({
      kind: 'Widget',
      metadata: { namespace: 'x', creationTimestamp: '2026-01-01T00:00:00Z' }
    });
    expect(s.rows.map(r => r.label)).toEqual(['Namespace', 'Created']);
    expect(s.state).toBeUndefined();
  });
});

describe('summarizeObject review regressions', () => {
  it('shows a service port that names no target as its own port, and not "undefined"', () => {
    const s = summarizeObject({
      kind: 'Service',
      metadata: { name: 's' },
      spec: { ports: [{ port: 80, protocol: 'TCP' }] }
    });
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect(JSON.stringify(s)).toContain('80→80/TCP');
  });

  it('does not call a pod that is starting up a failure', () => {
    const s = summarizeObject({
      kind: 'Pod',
      metadata: { name: 'p' },
      spec: { containers: [] },
      status: {
        phase: 'Pending',
        containerStatuses: [{ ready: false, state: { waiting: { reason: 'ContainerCreating' } } }]
      }
    });
    expect(s.state).toEqual({ text: 'ContainerCreating', tone: 'warn' });
  });

  it('tells a Deployment apart by what it selects and how its pods are', () => {
    const s = summarizeObject({
      kind: 'Deployment',
      metadata: { name: 'web' },
      spec: {
        replicas: 3,
        selector: {
          matchLabels: { app: 'web' },
          matchExpressions: [{ key: 'tier', operator: 'In', values: ['a', 'b'] }]
        }
      },
      status: { replicas: 3, readyReplicas: 2, availableReplicas: 2, updatedReplicas: 3 }
    });
    expect(s.rows.find(r => r.label === 'Selector')!.value).toBe('app=web, tier in (a,b)');
    expect(s.rows.find(r => r.label === 'Pods')!.value).toBe(
      '3 total · 2 ready · 2 available · 3 up to date'
    );
  });

  it('lists the keys of a ConfigMap with their sizes, never leaving the values to the YAML alone', () => {
    const s = summarizeObject({
      kind: 'ConfigMap',
      metadata: { name: 'cfg' },
      data: { 'app.properties': 'a=1\nb=2', unicode: 'héllo 世界' },
      binaryData: { blob: 'AAAAAAAA', one: 'AA==' }
    });
    expect(s.rows.filter(r => r.label === 'Key').map(r => r.value)).toEqual([
      'app.properties · 7 B',
      'unicode · 13 B',
      'blob · binary, 6 B',
      'one · binary, 1 B'
    ]);
  });
});
