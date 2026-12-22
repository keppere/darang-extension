// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const kubeApi = vi.hoisted(() => ({ onReachability: vi.fn() }));
vi.mock('./kube.api', () => ({ kubeApi }));

import { ReachabilityEffect } from './ReachabilityEffect';

afterEach(cleanup);

it('listens while mounted, once under StrictMode, and stops on unmount', () => {
  const stops: boolean[] = [];
  kubeApi.onReachability.mockImplementation(() => {
    const at = stops.push(false) - 1;
    return () => (stops[at] = true);
  });
  const { unmount } = render(
    <StrictMode>
      <ReachabilityEffect />
    </StrictMode>
  );
  expect(stops.filter(stopped => !stopped)).toHaveLength(1);
  unmount();
  expect(stops.every(Boolean)).toBe(true);
});
