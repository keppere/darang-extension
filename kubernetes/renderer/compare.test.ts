import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import { normalizeForCompare, withoutServerFields } from './compare';

const object = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: shop
  uid: abc
  resourceVersion: "12"
  creationTimestamp: "2026-10-01T00:00:00Z"
  generation: 4
  annotations:
    deployment.kubernetes.io/revision: "3"
    kubectl.kubernetes.io/last-applied-configuration: "{}"
    team: payments
spec:
  replicas: 2
  clusterIP: 10.0.0.1
status:
  readyReplicas: 2
`;

describe('normalizeForCompare', () => {
  it('drops what differs in every cluster and keeps what was configured', () => {
    const out = parse(normalizeForCompare(object));
    expect(out.status).toBeUndefined();
    expect(out.metadata).toEqual({
      name: 'web',
      namespace: 'shop',
      annotations: { team: 'payments' }
    });
    expect(out.spec).toEqual({ replicas: 2 });
  });

  it('drops the annotations field when nothing is left', () => {
    const out = parse(
      normalizeForCompare(
        'metadata:\n  name: x\n  annotations:\n    deployment.kubernetes.io/revision: "1"\n'
      )
    );
    expect(out.metadata).toEqual({ name: 'x' });
  });

  it('gives the same text for the same configuration in two clusters', () => {
    const other = object
      .replace('uid: abc', 'uid: zzz')
      .replace('"12"', '"99"')
      .replace('readyReplicas: 2', 'readyReplicas: 0');
    expect(normalizeForCompare(other)).toBe(normalizeForCompare(object));
  });

  it('leaves text that is not an object as it is', () => {
    expect(normalizeForCompare('- a\n- b\n')).toBe('- a\n- b\n');
    expect(normalizeForCompare('a: [')).toBe('a: [');
  });
});

describe('withoutServerFields', () => {
  it('has nothing to show for an empty answer', () => {
    expect(withoutServerFields('')).toBe('');
    expect(withoutServerFields('  \n')).toBe('');
  });

  it('drops what the server sets on an object that was not created, in every document', () => {
    const text = `kind: Deployment
apiVersion: apps/v1
metadata:
  name: web
  namespace: default
  uid: 2e790a82
  generation: 1
  creationTimestamp: "2026-10-31T07:29:20Z"
spec:
  replicas: 2
  template:
    metadata:
      creationTimestamp: null
      labels:
        app: web
status: {}
---
kind: ConfigMap
apiVersion: v1
metadata:
  name: cfg
  uid: 9
`;
    const out = withoutServerFields(text);
    for (const noise of ['uid', 'generation', 'creationTimestamp', 'status']) {
      expect(out).not.toContain(noise);
    }
    expect(out).toContain('name: web');
    expect(out).toContain('name: cfg');
    expect(out).toContain('replicas: 2');
    expect(out.match(/^---$/gm)).toHaveLength(1);
  });
});
