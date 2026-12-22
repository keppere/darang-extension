import { describe, expect, it } from 'vitest';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';
import { clusterMatchesQuery } from './clusterSearch';

const cluster = (over: Partial<KubeClusterConfig>): KubeClusterConfig => ({
  id: over.name ?? 'k',
  name: 'staging',
  kind: 'kubernetes',
  contextName: 'gke_acme_staging',
  serverUrl: 'https://10.0.0.5:6443',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false,
  ...over
});

describe("a cluster on Home's search", () => {
  it('is found by name, server address, context and the words kubernetes and k8s', () => {
    const c = cluster({ name: 'Prod EU' });
    expect(clusterMatchesQuery(c, 'prod')).toBe(true);
    expect(clusterMatchesQuery(c, '10.0.0.5')).toBe(true);
    expect(clusterMatchesQuery(c, 'acme_stag')).toBe(true);
    expect(clusterMatchesQuery(c, 'kube')).toBe(true);
    expect(clusterMatchesQuery(c, 'k8')).toBe(true);
    expect(clusterMatchesQuery(c, '')).toBe(true);
    expect(clusterMatchesQuery(c, 'postgres')).toBe(false);
  });

  it('is found by the environment words', () => {
    const k = cluster({ name: 'Eu', environment: 'production' });
    expect(clusterMatchesQuery(k, 'production')).toBe(true);
    expect(clusterMatchesQuery(k, 'development')).toBe(false);
  });
});
