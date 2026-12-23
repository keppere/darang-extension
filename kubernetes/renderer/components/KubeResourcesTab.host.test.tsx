// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';

vi.mock('../kube.api', () => ({
  kubeApi: {
    resources: () => new Promise(() => {}),
    namespaces: () => Promise.resolve([]),
    onStreamEvent: () => () => {}
  }
}));
vi.mock('@renderer/components/ui/VirtualTree', () => ({ VirtualTree: () => null }));
vi.mock('./KubeDetailPane', () => ({ KubeDetailPane: () => null }));

const { KubeResourcesTab } = await import('./KubeResourcesTab');
const { useLauncherStore } = await import('@renderer/launcher/launcher.store');

const tab = { id: 'res-1', title: 'Resources', kubeClusterId: 'c1' } as unknown as KubeTab;

afterEach(() => {
  cleanup();
  useLauncherStore.setState({ open: false });
});

it('focuses the filter when it comes to the front', () => {
  render(<KubeResourcesTab tab={tab} isActive />);
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
});

it('does not take focus from an open launcher, and takes it once the launcher closes', () => {
  useLauncherStore.setState({ open: true });
  const view = (isActive: boolean) => (
    <>
      <input aria-label="Launcher field" />
      <KubeResourcesTab tab={tab} isActive={isActive} />
    </>
  );
  const { rerender } = render(view(false));
  const launcherField = screen.getByLabelText('Launcher field');
  launcherField.focus();
  rerender(view(true));
  expect(document.activeElement).toBe(launcherField);

  act(() => useLauncherStore.setState({ open: false }));
  const [, filter] = screen.getAllByRole('textbox');
  expect(document.activeElement).toBe(filter);
});
