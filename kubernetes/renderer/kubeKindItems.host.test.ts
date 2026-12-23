// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

vi.mock('./kube.api', () => ({ kubeApi: {} }));

const { useKubeStore } = await import('./kube.store');
const { kubeKindItems } = await import('./kubeKindItems');

const cluster = (over: Partial<KubeClusterConfig>) =>
  ({
    id: 'k1',
    name: 'staging',
    serverUrl: 'https://10.0.0.5:6443',
    contextName: 'ctx',
    ...over
  }) as KubeClusterConfig;

beforeEach(() => useKubeStore.setState({ clusters: [] }));

describe('the saved clusters as kind items', () => {
  it('carries what Home files and finds a cluster by', () => {
    useKubeStore.setState({
      clusters: [
        cluster({ environment: 'production', readOnly: true, projects: [{ id: 'w1', name: 'W' }] })
      ]
    });
    const [item] = kubeKindItems.getItems();
    expect(item).toMatchObject({
      id: 'k1',
      name: 'staging',
      environment: 'production',
      readOnly: true,
      projects: [{ id: 'w1', name: 'W' }]
    });
    expect(item.matches('k8s')).toBe(true);
    expect(item.matches('postgres')).toBe(false);
  });

  it('hands out the same list until the clusters change', () => {
    useKubeStore.setState({ clusters: [cluster({})] });
    const first = kubeKindItems.getItems();
    expect(kubeKindItems.getItems()).toBe(first);
    useKubeStore.setState({ clusters: [cluster({ name: 'renamed' })] });
    expect(kubeKindItems.getItems()[0].name).toBe('renamed');
  });

  it('marks a locked cluster, and sends only the workspaces when they change', async () => {
    const update = vi.fn(async () => cluster({}));
    useKubeStore.setState({ clusters: [cluster({ decryptionRequired: true })], update });
    const [item] = kubeKindItems.getItems();
    expect(item.locked).toBe(true);

    await kubeKindItems.setProjects(item.id, [{ id: 'w2', name: 'B' }]);
    expect(update).toHaveBeenCalledWith({
      id: item.id,
      name: item.name,
      projects: [{ id: 'w2', name: 'B' }]
    });
  });
});
