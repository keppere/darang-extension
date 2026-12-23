// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: {
      loadTabs: vi.fn(() => Promise.resolve({ tabs: [], activeTabId: null })),
      saveTabs: vi.fn(() => Promise.resolve())
    }
  },
  invoke: vi.fn()
}));

vi.mock('../kube.api', () => ({
  kubeApi: {
    events: vi.fn().mockResolvedValue({ columns: [], rows: [] })
  }
}));

vi.mock('../openKubeObject', () => ({
  openKubeKind: vi.fn(),
  openKubeObject: vi.fn()
}));

import type { KubeNode } from '../kubeTree';
import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { KubeDetailPane } from './KubeDetailPane';
import * as openObjectModule from '../openKubeObject';

describe('KubeDetailPane', () => {
  const sampleInfo: KubeResourceInfo = {
    group: 'apps',
    version: 'v1',
    resource: 'deployments',
    singular: 'deployment',
    kind: 'Deployment',
    namespaced: true,
    verbs: ['get', 'list'],
    shortNames: ['deploy']
  };

  it('renders kind detail with kind icon and "Open list" button with ListTree icon', () => {
    const node: KubeNode = {
      type: 'kind',
      info: sampleInfo
    };

    const { container } = render(<KubeDetailPane clusterId="c1" node={node} />);

    // Kind icon for Deployment (Rocket -> lucide-rocket)
    const kindSvg = container.querySelector('.text-text-muted svg.lucide-rocket');
    expect(kindSvg).not.toBeNull();

    // "Open list" button
    const openListButton = screen.getByRole('button', { name: /Open list/i });
    expect(openListButton).toBeDefined();

    // ListTree icon on the button
    const listTreeSvg = openListButton.querySelector('svg.lucide-list-tree');
    expect(listTreeSvg).not.toBeNull();

    fireEvent.click(openListButton);
    expect(openObjectModule.openKubeKind).toHaveBeenCalledWith('c1', sampleInfo);
  });

  it('renders object detail with kind icon', () => {
    const node: KubeNode = {
      type: 'object',
      info: sampleInfo,
      ref: {
        group: 'apps',
        version: 'v1',
        resource: 'deployments',
        kind: 'Deployment',
        name: 'my-deploy',
        namespace: 'default'
      },
      cells: ['my-deploy'],
      columns: [{ name: 'Name', type: 'string', priority: 0 }]
    };

    const { container } = render(<KubeDetailPane clusterId="c1" node={node} />);

    // Kind icon for Deployment (Rocket -> lucide-rocket)
    const kindSvg = container.querySelector('.text-text-muted svg.lucide-rocket');
    expect(kindSvg).not.toBeNull();
    expect(screen.getByText('my-deploy')).toBeDefined();
  });
});
