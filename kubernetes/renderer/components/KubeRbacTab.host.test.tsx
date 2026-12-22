// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

const mocks = vi.hoisted(() => ({ rbacRules: vi.fn() }));
vi.mock('../kube.api', () => ({ kubeApi: mocks }));
vi.mock('../useKubeNamespaces', () => ({
  useKubeNamespaces: () => ['default', 'other']
}));

import { useKubeStore } from '../kube.store';
import { KubeRbacTab } from './KubeRbacTab';

const tab = (namespace?: string) =>
  ({
    id: 't1',
    title: 'Access',
    kubeClusterId: 'c1',
    kubeToolArgs: namespace ? { namespace } : {}
  }) as unknown as KubeTab;

beforeEach(() => {
  mocks.rbacRules.mockReset().mockResolvedValue({
    rules: [],
    namespace: '',
    nonResourceRules: [],
    incomplete: false
  });
  useKubeStore.setState({ resources: {}, loadResources: () => Promise.resolve([]) });
});
afterEach(cleanup);

describe('KubeRbacTab', () => {
  it('reads its own rules once on mount (twice at most under <StrictMode>)', async () => {
    render(
      <StrictMode>
        <KubeRbacTab tab={tab()} />
      </StrictMode>
    );
    await waitFor(() => expect(mocks.rbacRules).toHaveBeenCalled());
    expect(mocks.rbacRules.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('reads again for the namespace it is asked for, and not on other renders', async () => {
    const { rerender } = render(<KubeRbacTab tab={tab()} />);
    await waitFor(() => expect(mocks.rbacRules).toHaveBeenCalledTimes(1));
    rerender(<KubeRbacTab tab={tab()} />);
    expect(mocks.rbacRules).toHaveBeenCalledTimes(1);
    rerender(<KubeRbacTab tab={tab('other')} />);
    await waitFor(() => expect(mocks.rbacRules).toHaveBeenCalledTimes(2));
    expect(mocks.rbacRules).toHaveBeenLastCalledWith({ id: 'c1', namespace: 'other' });
  });
});
