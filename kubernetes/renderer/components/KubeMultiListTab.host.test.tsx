// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

const listResources = vi.hoisted(() => vi.fn());
vi.mock('../kube.api', () => ({ kubeApi: { listResources } }));
vi.mock('../scopedClusters', () => ({
  useScopedKubeClusters: () => [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' }
  ]
}));

import { KubeMultiListTab } from './KubeMultiListTab';

const table = {
  resource: {
    group: '',
    version: 'v1',
    resource: 'pods',
    kind: 'Pod',
    singular: 'pod',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [{ name: 'Name', type: 'string', priority: 0 }],
  rows: [['web']],
  refs: [{ group: '', version: 'v1', resource: 'pods', kind: 'Pod', name: 'web' }]
};
const tab = {
  id: 't1',
  title: 'Pods',
  kubeClusterId: 'a',
  kubeToolArgs: {
    resource: { group: '', version: 'v1', resource: 'pods' },
    clusterIds: ['a', 'b']
  }
} as unknown as KubeTab;

beforeEach(() => listResources.mockReset().mockResolvedValue(table));
afterEach(cleanup);

describe('KubeMultiListTab', () => {
  it('asks each chosen cluster once, also under <StrictMode> (twice at most)', async () => {
    render(
      <StrictMode>
        <KubeMultiListTab tab={tab} />
      </StrictMode>
    );
    await waitFor(() => expect(screen.getAllByText('web').length).toBeGreaterThan(0));
    expect(listResources.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('asks every cluster again on Refresh, and not otherwise', async () => {
    render(<KubeMultiListTab tab={tab} />);
    await waitFor(() => expect(listResources).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText('web').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(listResources).toHaveBeenCalledTimes(4));
  });
});
