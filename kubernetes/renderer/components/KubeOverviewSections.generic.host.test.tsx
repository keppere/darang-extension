// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { ObjectSummary } from '../objectSummary';
import { KubeOverviewSections } from './KubeOverviewSections';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {}
  },
  invoke: vi.fn()
}));
vi.mock('./KubeRelatedLists', () => ({ KubeRelatedLists: () => null }));
vi.mock('./metrics/KubeMetricsPanel', () => ({ KubeMetricsPanel: () => null }));

afterEach(cleanup);

const widgetRef: KubeObjectRef = {
  group: 'example.com',
  version: 'v1',
  resource: 'widgets',
  kind: 'Widget',
  name: 'w1',
  namespace: 'prod'
};
const summary: ObjectSummary = { rows: [], labels: [], conditions: [], owners: [] };

describe('a kind without a page of its own', () => {
  it('lays out its spec and status as they are (the real registry, no mock)', () => {
    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={widgetRef}
        object={{
          kind: 'Widget',
          apiVersion: 'example.com/v1',
          metadata: { name: 'w1', namespace: 'prod', creationTimestamp: '2026-10-31T00:00:00Z' },
          spec: { size: 'large', replicas: 3 },
          status: { phase: 'Ready' }
        }}
        summary={summary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByText('Spec')).toBeDefined();
    expect(screen.getByText('size')).toBeDefined();
    expect(screen.getByText('large')).toBeDefined();
    expect(screen.getByText('Status')).toBeDefined();
    expect(screen.getByText('phase')).toBeDefined();
    expect(screen.getByText('Ready')).toBeDefined();
  });
});
