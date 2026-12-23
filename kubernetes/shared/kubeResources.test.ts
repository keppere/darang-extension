import { describe, it, expect } from 'vitest';
import { browsableResources, kubeGroupOf, kubeResourceLabel } from './kubeResources';
import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';

const res = (group: string, resource: string, verbs = ['get', 'list']): KubeResourceInfo => ({
  group,
  version: 'v1',
  resource,
  kind: resource,
  singular: resource,
  namespaced: true,
  verbs,
  shortNames: []
});

describe('kubeGroupOf', () => {
  it('places the well-known kinds, and everything else under custom resources', () => {
    expect(kubeGroupOf(res('apps', 'deployments'))).toBe('workloads');
    expect(kubeGroupOf(res('', 'pods'))).toBe('workloads');
    expect(kubeGroupOf(res('', 'services'))).toBe('network');
    expect(kubeGroupOf(res('', 'secrets'))).toBe('config');
    expect(kubeGroupOf(res('', 'nodes'))).toBe('top');
    expect(kubeGroupOf(res('autoscaling', 'horizontalpodautoscalers'))).toBe('config');
    expect(kubeGroupOf(res('apiextensions.k8s.io', 'customresourcedefinitions'))).toBe('custom');
    expect(kubeGroupOf(res('cert-manager.io', 'certificates'))).toBe('custom');
  });

  it('keeps the built-in kinds out of custom resources', () => {
    expect(kubeGroupOf(res('apps', 'controllerrevisions'))).toBe('workloads');
    expect(kubeGroupOf(res('', 'podtemplates'))).toBe('workloads');
    expect(kubeGroupOf(res('', 'componentstatuses'))).toBe('cluster');
    expect(kubeGroupOf(res('apiregistration.k8s.io', 'apiservices'))).toBe('cluster');
    expect(kubeGroupOf(res('flowcontrol.apiserver.k8s.io', 'flowschemas'))).toBe('cluster');
    expect(kubeGroupOf(res('certificates.k8s.io', 'certificatesigningrequests'))).toBe('access');
  });

  it('does not confuse a custom resource named like a core one', () => {
    expect(kubeGroupOf(res('example.com', 'pods'))).toBe('custom');
  });
});

describe('browsableResources', () => {
  it('drops what cannot be listed, and sorts by group then by familiarity', () => {
    const sorted = browsableResources([
      res('cert-manager.io', 'certificates'),
      res('', 'services'),
      res('apps', 'deployments'),
      res('', 'pods'),
      res('authentication.k8s.io', 'tokenreviews', ['create']),
      res('', 'nodes')
    ]).map(kubeResourceLabel);
    expect(sorted).toEqual([
      'nodes',
      'pods',
      'deployments.apps',
      'services',
      'certificates.cert-manager.io'
    ]);
  });

  it('keeps only the core events when the cluster serves both', () => {
    const labels = browsableResources([res('', 'events'), res('events.k8s.io', 'events')]).map(
      kubeResourceLabel
    );
    expect(labels).toEqual(['events']);
  });
});

describe('kubeResourceLabel', () => {
  it('names a non-core resource the way kubectl does', () => {
    expect(kubeResourceLabel(res('apps', 'deployments'))).toBe('deployments.apps');
    expect(kubeResourceLabel(res('', 'pods'))).toBe('pods');
  });
});
