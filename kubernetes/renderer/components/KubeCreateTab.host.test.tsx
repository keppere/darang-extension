// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

vi.mock('../kube.api', () => ({ kubeApi: {} }));
let namespaces: string[] = [];
vi.mock('../useKubeNamespaces', () => ({
  pickNamespace: (list: string[]) => list[0],
  useKubeNamespaces: () => namespaces
}));
vi.mock('./YamlBox', () => ({
  YamlBox: ({ value }: { value: string }) => <div data-testid="manifest">{value}</div>
}));

import { KubeCreateTab } from './KubeCreateTab';

const tab = { id: 't1', title: 'Create', kubeClusterId: 'c1' } as unknown as KubeTab;

afterEach(cleanup);

describe('KubeCreateTab', () => {
  it('fills the manifest from the template with the namespace once the namespaces are known', () => {
    namespaces = [];
    const { rerender } = render(<KubeCreateTab tab={tab} />);
    expect(screen.getByTestId('manifest').textContent).toContain('kind: Deployment');
    expect(screen.getByTestId('manifest').textContent).not.toContain('namespace: default');
    namespaces = ['default'];
    rerender(<KubeCreateTab tab={tab} />);
    expect(screen.getByTestId('manifest').textContent).toContain('namespace: default');
  });
});
