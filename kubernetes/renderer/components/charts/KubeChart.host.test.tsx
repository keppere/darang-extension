// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

const mockDispose1 = vi.fn();
const mockDispose2 = vi.fn();
const mockSetOption1 = vi.fn();
const mockSetOption2 = vi.fn();
const mockResize1 = vi.fn();
const mockResize2 = vi.fn();

let instanceCount = 0;
const mockInit = vi.fn().mockImplementation(() => {
  instanceCount++;
  if (instanceCount === 1) {
    return {
      dispose: mockDispose1,
      setOption: mockSetOption1,
      resize: mockResize1
    };
  }
  return {
    dispose: mockDispose2,
    setOption: mockSetOption2,
    resize: mockResize2
  };
});

const mockGetInstanceByDom = vi.fn().mockReturnValue(null);

vi.mock('echarts', () => ({
  init: (...args: unknown[]) => mockInit(...args),
  getInstanceByDom: (...args: unknown[]) => mockGetInstanceByDom(...args)
}));

// Import component after mock
import { KubeChart } from './KubeChart';

describe('KubeChart', () => {
  const origResizeObserver = globalThis.ResizeObserver;
  let mockObserve: Mock<ResizeObserver['observe']>;
  let mockDisconnect: Mock<ResizeObserver['disconnect']>;

  beforeEach(() => {
    vi.clearAllMocks();
    instanceCount = 0;
    mockObserve = vi.fn<ResizeObserver['observe']>();
    mockDisconnect = vi.fn<ResizeObserver['disconnect']>();

    class MockResizeObserver implements ResizeObserver {
      observe = mockObserve;
      disconnect = mockDisconnect;
      unobserve = vi.fn<ResizeObserver['unobserve']>();
    }
    globalThis.ResizeObserver = MockResizeObserver;
  });

  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = origResizeObserver;
  });

  it('draws one chart under React.StrictMode double mount and disposes it on unmount', async () => {
    const option = { title: { text: 'Test' } };

    const { unmount } = render(
      <React.StrictMode>
        <KubeChart option={option} />
      </React.StrictMode>
    );

    // ECharts arrives after the double mount: only the mount that stayed draws.
    await waitFor(() => expect(mockInit).toHaveBeenCalledTimes(1));
    expect(mockSetOption1).toHaveBeenCalledTimes(1);
    expect(mockObserve).toHaveBeenCalled();

    unmount();

    expect(mockDispose1).toHaveBeenCalledTimes(1);
    expect(mockDisconnect).toHaveBeenCalled();
  });

  it('draws nothing when it unmounts before ECharts arrives', async () => {
    const { unmount } = render(<KubeChart option={{}} />);
    unmount();
    await Promise.resolve();
    await import('echarts');
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('updates setOption when option prop changes', async () => {
    const initialOption = { series: [{ name: 'A', data: [1] }] };
    const nextOption = { series: [{ name: 'B', data: [2] }] };

    const { rerender } = render(<KubeChart option={initialOption} />);

    await waitFor(() => expect(mockSetOption1).toHaveBeenCalledTimes(1));

    rerender(<KubeChart option={nextOption} />);

    expect(mockSetOption1).toHaveBeenCalledTimes(2);
  });

  it('updates setOption when theme attribute changes on document.documentElement', async () => {
    let observerCallback:
      ((mutations: MutationRecord[], observer: MutationObserver) => void) | null = null;
    const origMutationObserver = globalThis.MutationObserver;
    const mockObs = vi.fn();
    const mockDisc = vi.fn();

    class MockMutationObserver {
      constructor(callback: MutationCallback) {
        observerCallback = callback;
      }
      observe = mockObs;
      disconnect = mockDisc;
      takeRecords = vi.fn();
    }
    globalThis.MutationObserver = MockMutationObserver;

    try {
      render(<KubeChart option={{ title: { text: 'Themed' } }} />);
      await waitFor(() => expect(mockSetOption1).toHaveBeenCalledTimes(1));

      // Simulate theme change
      if (observerCallback) {
        (observerCallback as (mutations: MutationRecord[], observer: MutationObserver) => void)(
          [{} as MutationRecord],
          {} as MutationObserver
        );
      }

      expect(mockSetOption1).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.MutationObserver = origMutationObserver;
    }
  });
});
