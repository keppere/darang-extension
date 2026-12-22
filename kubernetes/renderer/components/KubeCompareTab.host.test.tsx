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

const object = vi.hoisted(() => vi.fn());
vi.mock('../kube.api', () => ({ kubeApi: { object } }));
let others: Array<{ id: string; name: string }> = [];
vi.mock('../scopedClusters', () => ({
  useScopedKubeClustersKeeping: () => others
}));
vi.mock('./YamlBox', () => ({ YamlDiff: () => null }));

import { KubeCompareTab } from './KubeCompareTab';

const tab = {
  id: 't1',
  title: 'Compare',
  kubeClusterId: 'here',
  kubeToolArgs: {
    ref: {
      group: 'apps',
      version: 'v1',
      resource: 'deployments',
      name: 'web',
      namespace: 'default'
    }
  }
} as unknown as KubeTab;

beforeEach(() => {
  others = [{ id: 'there', name: 'There' }];
  object.mockReset().mockResolvedValue('kind: Deployment\n');
});
afterEach(cleanup);

describe('KubeCompareTab', () => {
  it('compares once, with the first other cluster, as soon as there is one', async () => {
    others = [];
    const { rerender } = render(<KubeCompareTab tab={tab} />);
    expect(object).not.toHaveBeenCalled();
    others = [{ id: 'there', name: 'There' }];
    rerender(<KubeCompareTab tab={tab} />);
    await waitFor(() => expect(object).toHaveBeenCalledTimes(2));
    expect(object.mock.calls.map(c => c[0].id).sort()).toEqual(['here', 'there']);
    rerender(<KubeCompareTab tab={tab} />);
    expect(object).toHaveBeenCalledTimes(2);
  });

  it('under <StrictMode> compares at most twice over', async () => {
    render(
      <StrictMode>
        <KubeCompareTab tab={tab} />
      </StrictMode>
    );
    await waitFor(() => expect(object).toHaveBeenCalled());
    expect(object.mock.calls.length).toBeLessThanOrEqual(4);
  });
});
