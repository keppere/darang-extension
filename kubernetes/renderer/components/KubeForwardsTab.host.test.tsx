// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';
import type { KubeActiveForward } from '@ext/kubernetes/shared/types';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

const mocks = vi.hoisted(() => ({
  forwardList: vi.fn(),
  forwardSavedList: vi.fn()
}));

vi.mock('../kube.api', () => ({
  kubeApi: {
    forwardList: mocks.forwardList,
    forwardSavedList: mocks.forwardSavedList,
    listResources: vi.fn().mockResolvedValue({ rows: [] }),
    forwardClose: vi.fn(),
    forwardOpenBrowser: vi.fn()
  }
}));
vi.mock('../useKubeNamespaces', () => ({
  pickNamespace: () => 'default',
  useKubeNamespaces: () => ['default']
}));

import { KubeForwardsTab } from './KubeForwardsTab';

const tab = { id: 't1', title: 'Forwards', kubeClusterId: 'c1' } as unknown as KubeTab;

const forward = (name: string, problem?: string): KubeActiveForward => ({
  forwardId: name,
  target: { namespace: 'default', kind: 'pod', name },
  pairs: [{ local: 8080, remote: 80 }],
  ...(problem ? { problem } : {})
});

beforeEach(() => {
  mocks.forwardSavedList.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('KubeForwardsTab', () => {
  it('lists a forward that reports a problem apart from the ones that work', async () => {
    mocks.forwardList.mockResolvedValue([
      forward('web-1'),
      forward('api-1', 'Nothing listens on port 80 in that pod.')
    ]);
    render(<KubeForwardsTab tab={tab} />);

    const problem = await screen.findByRole('heading', { name: /^Problem \(1\)$/ });
    const running = screen.getByRole('heading', { name: 'Running' });
    const problemSection = problem.closest('section')!;
    const runningSection = running.closest('section')!;

    expect(within(problemSection).getByText(/default\/api-1|api-1/)).toBeTruthy();
    expect(within(problemSection).getByRole('alert').textContent).toContain('Nothing listens');
    expect(within(runningSection).getByText(/web-1/)).toBeTruthy();
    expect(within(runningSection).queryByText(/api-1/)).toBeNull();
  });

  it('shows no Problem heading while every forward works', async () => {
    mocks.forwardList.mockResolvedValue([forward('web-1')]);
    render(<KubeForwardsTab tab={tab} />);
    await waitFor(() => expect(screen.getByText(/web-1/)).toBeTruthy());
    expect(screen.queryByRole('heading', { name: /Problem/ })).toBeNull();
  });
});
