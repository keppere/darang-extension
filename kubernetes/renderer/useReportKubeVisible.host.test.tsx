// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const kubeApi = vi.hoisted(() => ({
  setVisible: vi.fn().mockResolvedValue(undefined),
  reachabilityGet: vi.fn().mockResolvedValue({ id: 'c1', ok: true, since: 12345 })
}));
vi.mock('./kube.api', () => ({ kubeApi }));

import {
  useReportKubeVisible,
  resetClusterMountCountsForTest,
  getClusterMountCount
} from './useReportKubeVisible';

function TestTab({ clusterId }: { clusterId: string }) {
  useReportKubeVisible(clusterId);
  return <div data-testid={`tab-${clusterId}`}>Tab {clusterId}</div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetClusterMountCountsForTest();
});
afterEach(cleanup);

describe('useReportKubeVisible', () => {
  it('reports visible true on mount and false on unmount', () => {
    const { unmount } = render(<TestTab clusterId="c1" />);

    expect(kubeApi.setVisible).toHaveBeenCalledWith('c1', true);
    expect(kubeApi.reachabilityGet).toHaveBeenCalledWith('c1');
    expect(getClusterMountCount('c1')).toBe(1);

    unmount();

    expect(kubeApi.setVisible).toHaveBeenCalledWith('c1', false);
    expect(getClusterMountCount('c1')).toBe(0);
  });

  it('keeps cluster visible when closing one of two tabs of the same cluster', () => {
    function TwoTabs({ showTab2 }: { showTab2: boolean }) {
      return (
        <div>
          <TestTab clusterId="c1" />
          {showTab2 && <TestTab clusterId="c1" />}
        </div>
      );
    }

    const { rerender, unmount } = render(<TwoTabs showTab2={true} />);

    // Mounted two tabs for c1
    expect(getClusterMountCount('c1')).toBe(2);
    // setVisible(true) called on first mount
    expect(kubeApi.setVisible).toHaveBeenCalledWith('c1', true);

    kubeApi.setVisible.mockClear();

    // Close tab 2
    rerender(<TwoTabs showTab2={false} />);

    // Count drops to 1, cluster stays visible: setVisible(false) must NOT be called
    expect(getClusterMountCount('c1')).toBe(1);
    expect(kubeApi.setVisible).not.toHaveBeenCalledWith('c1', false);

    // Unmount last tab
    unmount();
    expect(getClusterMountCount('c1')).toBe(0);
    expect(kubeApi.setVisible).toHaveBeenCalledWith('c1', false);
  });

  it('survives React StrictMode double mount cleanly', () => {
    const { unmount } = render(
      <StrictMode>
        <TestTab clusterId="c1" />
      </StrictMode>
    );

    // After StrictMode mount-unmount-mount cycle, count should be exactly 1
    expect(getClusterMountCount('c1')).toBe(1);
    // Last setVisible call was true
    const calls = kubeApi.setVisible.mock.calls.filter(c => c[0] === 'c1');
    expect(calls[calls.length - 1]).toEqual(['c1', true]);

    unmount();
    expect(getClusterMountCount('c1')).toBe(0);
    expect(kubeApi.setVisible).toHaveBeenLastCalledWith('c1', false);
  });
});
