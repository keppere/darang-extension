import { describe, expect, it, vi } from 'vitest';

vi.mock('./kube.api', () => ({ kubeApi: {} }));

import { pickNamespace } from './useKubeNamespaces';

describe('pickNamespace', () => {
  it('starts on the namespace the cluster opens on, when it exists', () => {
    expect(pickNamespace(['default', 'darang-uat', 'kube-system'], 'darang-uat')).toBe(
      'darang-uat'
    );
  });

  it('falls back to default, then to the first', () => {
    expect(pickNamespace(['a', 'default'], 'gone')).toBe('default');
    expect(pickNamespace(['a', 'default'])).toBe('default');
    expect(pickNamespace(['b', 'a'])).toBe('b');
  });

  it('has no answer until the namespaces are known', () => {
    expect(pickNamespace([], 'darang-uat')).toBeUndefined();
  });
});
