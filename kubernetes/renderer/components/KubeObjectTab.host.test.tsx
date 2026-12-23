// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type * as TabsModule from '@host/renderer/tabs';
import type * as KubetabsModule from '../kubeTabs';
import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import { useKubeTabStatusStore } from '../kubeTabStatus.store';
import { unsavedKubeEdits, useKubeEditDraftStore } from '../kubeEditDraft.store';
import { resetObjectViewCache } from '../objectViewCache';
import { KubeObjectTab } from './KubeObjectTab';

// The tabs that are open (a cold page whose tab is still open keeps its draft), and the view the page asks for.
const { openTabs, setKubeView } = vi.hoisted(() => ({
  openTabs: new Set<string>(),
  setKubeView: vi.fn()
}));
vi.mock('@host/renderer/tabs', async importActual => ({
  ...(await importActual<typeof TabsModule>()),
  readTabPayload: (tabId: string) => (openTabs.has(tabId) ? {} : undefined),
  closeTabs: vi.fn()
}));
vi.mock('../kubeTabs', async importActual => ({
  ...(await importActual<typeof KubetabsModule>()),
  setKubeView
}));
vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

let currentWatchState = {
  object: {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'my-deploy', namespace: 'default', resourceVersion: '10' },
    spec: { replicas: 3 },
    status: { readyReplicas: 3 }
  } as Record<string, unknown> | null,
  live: true,
  reconnecting: false,
  deleted: false,
  loading: false,
  error: '',
  reload: vi.fn()
};

vi.mock('../useKubeObjectWatch', () => ({
  useKubeObjectWatch: () => currentWatchState
}));

vi.mock('../useKubeMetrics', () => ({
  useKubeMetrics: () => ({
    available: false,
    rows: new Map(),
    history: { samples: () => [] }
  })
}));

vi.mock('../kube.api', () => ({
  kubeApi: {
    events: () =>
      Promise.resolve({
        resource: {
          group: '',
          version: 'v1',
          resource: 'events',
          kind: 'Event',
          singular: 'event',
          namespaced: true,
          verbs: [],
          shortNames: []
        },
        columns: [],
        rows: [],
        refs: []
      }),
    revealSecret: () => Promise.resolve('secret-value'),
    listResources: () =>
      Promise.resolve({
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
        columns: [],
        rows: [],
        refs: [],
        objects: []
      }),
    watchStart: () => Promise.resolve({ watchId: 'w1' }),
    watchStop: () => Promise.resolve(),
    onWatchBatch: () => () => undefined
  }
}));

vi.mock('./KubeRelatedLists', () => ({
  KubeRelatedLists: () => <div data-testid="related-lists" />
}));

vi.mock('./metrics/KubeMetricsPanel', () => ({
  KubeMetricsPanel: () => null
}));

vi.mock('./KubeApplyReview', () => ({
  KubeApplyReview: (props: {
    proposed: string;
    original: string;
    conflicts?: number;
    onApplied: () => void;
  }) => (
    <div data-testid="apply-review" data-conflicts={props.conflicts}>
      <pre data-testid="review-proposed">{props.proposed}</pre>
      <button type="button" onClick={props.onApplied}>
        pretend applied
      </button>
    </div>
  )
}));

// Monaco does not run in happy-dom: a textarea stands in for the YAML editor (typing is a change event).
vi.mock('./YamlBox', () => ({
  YamlBox: ({
    value,
    onChange,
    readOnly
  }: {
    value: string;
    onChange?: (value: string) => void;
    readOnly?: boolean;
  }) => (
    <textarea
      aria-label="Object YAML"
      value={value}
      readOnly={readOnly}
      onChange={e => onChange?.(e.target.value)}
    />
  ),
  YamlDiff: () => null
}));

const mockTab = {
  id: 'tab-1',
  title: 'my-deploy',
  kubeClusterId: 'cluster-1',
  kubeObject: {
    group: 'apps',
    version: 'v1',
    resource: 'deployments',
    kind: 'Deployment',
    name: 'my-deploy',
    namespace: 'default'
  },
  kubeView: 'overview'
} as KubeTab;

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  // No tab is open unless a test opens one: a tab left open would keep its draft past the test.
  openTabs.clear();
  resetObjectViewCache();
  useKubeStore.setState({
    clusters: [{ id: 'cluster-1', name: 'prod-k8s', readOnly: false } as never],
    scope: {}
  });
  useKubeTabStatusStore.setState({ byTab: {} });
  currentWatchState = {
    object: {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'my-deploy', namespace: 'default', resourceVersion: '10' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3 }
    },
    live: true,
    reconnecting: false,
    deleted: false,
    loading: false,
    error: '',
    reload: vi.fn()
  };
});

// The page also has buttons of its own editing (Add a label, Remove, Revert…): the order that matters is the action bar's.
const ACTION_NAMES = [
  'Logs',
  'Shell',
  'Port-forward',
  'Scale',
  'Restart',
  'Cordon',
  'Uncordon',
  'Drain',
  'Edit YAML',
  'Delete',
  'Refresh'
];

describe('KubeObjectTab', () => {
  it('renders title, kind badge, secondary info, view tabs, and publishes live status', async () => {
    render(<KubeObjectTab tab={mockTab} isActive />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    // Object title
    // The name is the title and also the first row of the Deployment's properties.
    expect(screen.getAllByText('my-deploy').length).toBeGreaterThan(0);

    // Watch status published to status store (Live is no longer in the header)
    expect(useKubeTabStatusStore.getState().byTab[mockTab.id]).toEqual({
      type: 'object',
      live: true,
      reconnecting: false,
      deleted: false
    });

    // Header has kind badge text, secondary info without the kind, and no Running/Live text
    const header = screen.getByTestId('kube-tab-header');
    const h = within(header);
    expect(h.getByText('Deployment')).toBeDefined();
    expect(h.getByText('default · prod-k8s')).toBeDefined();
    expect(h.queryByText(/Deployment ·/)).toBeNull();
    expect(h.queryByText('Live')).toBeNull();
    expect(h.queryByText('Running')).toBeNull();

    // Views
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'YAML' })).toBeDefined();
    // Events end the Overview; there is no tab for them.
    expect(screen.queryByRole('tab', { name: 'Events' })).toBeNull();
  });

  it('action buttons are icons in canonical order on Deployment', async () => {
    render(<KubeObjectTab tab={mockTab} isActive />);

    const buttons = screen.getAllByRole('button');
    const labels = buttons
      .map(b => b.getAttribute('aria-label'))
      .filter((l): l is string => !!l && ACTION_NAMES.includes(l));
    expect(labels).toEqual(['Scale', 'Restart', 'Edit YAML', 'Delete', 'Refresh']);

    // The action buttons are icons: no text (the page's own link buttons, such as a Namespace, are not actions).
    for (const button of buttons.filter(b =>
      ACTION_NAMES.includes(b.getAttribute('aria-label') ?? '')
    )) {
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).not.toBeNull();
    }
  });

  it('Pod has Logs, Shell, Port-forward, Edit YAML, Delete, Refresh in that order', async () => {
    const podTab = {
      id: 'tab-pod-1',
      title: 'worker-pod',
      kubeClusterId: 'cluster-1',
      kubeObject: {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        name: 'worker-pod',
        namespace: 'default'
      },
      kubeView: 'overview'
    } as KubeTab;

    render(<KubeObjectTab tab={podTab} isActive />);

    const buttons = screen.getAllByRole('button');
    const labels = buttons
      .map(b => b.getAttribute('aria-label'))
      .filter((l): l is string => !!l && ACTION_NAMES.includes(l));
    expect(labels).toEqual(['Logs', 'Shell', 'Port-forward', 'Edit YAML', 'Delete', 'Refresh']);
  });

  it('clicking Edit YAML opens the YAML view, which is an editor from the start', async () => {
    setKubeView.mockClear();

    const { rerender } = render(<KubeObjectTab tab={mockTab} isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit YAML' }));
    expect(setKubeView).toHaveBeenCalledWith('tab-1', 'yaml');

    rerender(<KubeObjectTab tab={{ ...mockTab, kubeView: 'yaml' }} isActive />);
    const editor = screen.getByRole('textbox', { name: 'Object YAML' }) as HTMLTextAreaElement;
    expect(editor.readOnly).toBe(false);
    expect(editor.value).toMatch(/replicas: 3/);
    // Nothing is changed yet, so there is nothing to discard or apply.
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('an old "events" view opens the Overview, whose last section is the events', async () => {
    setKubeView.mockClear();
    render(<KubeObjectTab tab={{ ...mockTab, kubeView: 'events' }} isActive />);

    expect(setKubeView).toHaveBeenCalledWith('tab-1', 'overview');
    expect(screen.getByText('Events')).toBeDefined();
    expect(screen.queryByRole('tab', { name: 'Events' })).toBeNull();
  });

  it('publishes reconnecting status when watch is dropped', async () => {
    currentWatchState.live = false;
    currentWatchState.reconnecting = true;

    render(<KubeObjectTab tab={mockTab} isActive />);

    expect(useKubeTabStatusStore.getState().byTab[mockTab.id]).toEqual({
      type: 'object',
      live: false,
      reconnecting: true,
      deleted: false
    });
  });

  it('displays deleted badge and warning banner when object is deleted', async () => {
    currentWatchState.deleted = true;

    render(<KubeObjectTab tab={mockTab} isActive />);

    expect(screen.getByText('Deleted')).toBeDefined();
    expect(screen.getByText('This object was deleted from the cluster.')).toBeDefined();
  });

  it('a deleted object cannot be changed again: Delete and Edit wait, Refresh still works', async () => {
    currentWatchState.deleted = true;

    render(<KubeObjectTab tab={mockTab} isActive />);

    expect(screen.getByRole('button', { name: 'Delete' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(false);
  });

  it('triggers reload when Refresh button is clicked', async () => {
    render(<KubeObjectTab tab={mockTab} isActive />);

    const refreshBtn = screen.getByRole('button', { name: 'Refresh' });
    fireEvent.click(refreshBtn);

    expect(currentWatchState.reload).toHaveBeenCalledTimes(1);
  });

  it('shows what the cluster has in the YAML view and follows a live update while nothing is typed', async () => {
    const yamlTab = { ...mockTab, kubeView: 'yaml' } as KubeTab;
    const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
    const editor = () =>
      screen.getByRole('textbox', { name: 'Object YAML' }) as HTMLTextAreaElement;
    expect(editor().value).toMatch(/replicas: 3/);

    currentWatchState = {
      ...currentWatchState,
      object: { ...currentWatchState.object, spec: { replicas: 10 } }
    };
    rerender(<KubeObjectTab tab={yamlTab} isActive />);
    expect(editor().value).toMatch(/replicas: 10/);
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('a page built again comes back scrolled where it was left', async () => {
    // happy-dom has no layout, so it keeps no scroll offset: a plain per-element property stands in for it.
    const tops = new WeakMap<Element, number>();
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: Element) {
        return tops.get(this) ?? 0;
      },
      set(this: Element, value: number) {
        tops.set(this, value);
      }
    });
    onTestFinished(
      () => void delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTop
    );
    // The tab stays open while its page goes cold: a closed tab would take its view state with it.
    openTabs.add(mockTab.id);
    const scroller = () => document.querySelector('.selectable.overflow-y-auto') as HTMLElement;
    const first = render(<KubeObjectTab tab={mockTab} isActive />);
    await screen.findByText(/ready/);
    scroller().scrollTop = 140;
    fireEvent.scroll(scroller());
    first.unmount();
    render(<KubeObjectTab tab={mockTab} isActive />);
    await screen.findByText(/ready/);
    expect(scroller().scrollTop).toBe(140);
  });

  it('does not offer editing while the object is being read again', async () => {
    currentWatchState = { ...currentWatchState, loading: true };
    render(<KubeObjectTab tab={mockTab} isActive />);
    await screen.findByText(/ready/);
    expect(screen.queryByRole('button', { name: 'Edit Replicas' })).toBeNull();
  });

  it('a <StrictMode> render leaves exactly one status entry and clears it on unmount', () => {
    const { unmount } = render(
      <StrictMode>
        <KubeObjectTab tab={mockTab} isActive />
      </StrictMode>
    );

    expect(Object.keys(useKubeTabStatusStore.getState().byTab)).toEqual([mockTab.id]);
    expect(useKubeTabStatusStore.getState().byTab[mockTab.id]?.live).toBe(true);

    unmount();
    expect(useKubeTabStatusStore.getState().byTab[mockTab.id]).toBeUndefined();
  });

  describe('editing the Overview in place', () => {
    const edit = async (name: string, value: string) => {
      fireEvent.doubleClick(await screen.findByRole('button', { name: `Edit ${name}` }));
      const input = screen.getByRole('textbox', { name });
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };

    it('a double click edits a value into the draft: the bar, the dot and the close guard follow, Discard undoes it', async () => {
      render(<KubeObjectTab tab={mockTab} isActive />);
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      await edit('Replicas', '5');
      const bar = screen.getByRole('region', { name: 'Unsaved changes' });
      expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
      expect(screen.getByRole('img', { name: 'Unsaved changes' })).toBeTruthy();
      expect(unsavedKubeEdits(mockTab.id)).toBe(1);
      fireEvent.click(within(bar).getByRole('button', { name: 'Discard' }));
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      expect(unsavedKubeEdits(mockTab.id)).toBe(0);
    });

    it('a tab that goes cold and comes back still has its edits; a closed tab takes them with it', async () => {
      openTabs.add(mockTab.id);
      const first = render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      // Cold: the page unmounts while its tab is still open.
      first.unmount();
      expect(unsavedKubeEdits(mockTab.id)).toBe(1);
      render(<KubeObjectTab tab={mockTab} isActive />);
      expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
      cleanup();
      // Closed: the tab is gone from the store, then the page unmounts.
      openTabs.clear();
      const again = render(<KubeObjectTab tab={mockTab} isActive />);
      again.unmount();
      expect(useKubeEditDraftStore.getState().drafts[mockTab.id]).toBeUndefined();
    });

    it('editing a value back to what it was leaves nothing to save', async () => {
      render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      await edit('Replicas', '3');
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    });

    it('Apply… opens the review with the manifest the edits make, and applying clears the draft and reloads', async () => {
      render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      fireEvent.click(screen.getByRole('button', { name: 'Apply…' }));
      const proposed = await screen.findByTestId('review-proposed');
      expect(proposed.textContent).toMatch(/replicas: 5/);
      expect(proposed.textContent).not.toMatch(/replicas: 3/);
      fireEvent.click(screen.getByRole('button', { name: 'pretend applied' }));
      expect(screen.queryByTestId('apply-review')).toBeNull();
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      expect(currentWatchState.reload).toHaveBeenCalled();
    });

    it('keeps the draft while the YAML view shows, and a live update of the object does not clear it', async () => {
      const { rerender } = render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      rerender(<KubeObjectTab tab={{ ...mockTab, kubeView: 'yaml' }} isActive />);
      rerender(<KubeObjectTab tab={{ ...mockTab, kubeView: 'overview' }} isActive />);
      expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
      currentWatchState = {
        ...currentWatchState,
        object: {
          ...(currentWatchState.object as Record<string, unknown>),
          status: { readyReplicas: 2 }
        }
      };
      rerender(<KubeObjectTab tab={{ ...mockTab, kubeView: 'overview' }} isActive />);
      expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
    });

    it('warns when the cluster changes the edited field meanwhile', async () => {
      const { rerender } = render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      currentWatchState = {
        ...currentWatchState,
        object: {
          ...(currentWatchState.object as Record<string, unknown>),
          spec: { replicas: 4 }
        }
      };
      rerender(<KubeObjectTab tab={mockTab} isActive />);
      expect(
        screen.getByText(/The cluster changed a value after you started editing it/)
      ).toBeTruthy();
    });

    it('passes the conflict count to KubeApplyReview when the cluster changed a field', async () => {
      const { rerender } = render(<KubeObjectTab tab={mockTab} isActive />);
      await edit('Replicas', '5');
      currentWatchState = {
        ...currentWatchState,
        object: {
          ...(currentWatchState.object as Record<string, unknown>),
          spec: { replicas: 4 }
        }
      };
      rerender(<KubeObjectTab tab={mockTab} isActive />);
      fireEvent.click(screen.getByRole('button', { name: 'Apply…' }));
      const review = await screen.findByTestId('apply-review');
      expect(review.getAttribute('data-conflicts')).toBe('1');
    });

    it('offers nothing to edit on a read-only cluster, and says why', async () => {
      useKubeStore.setState({
        clusters: [{ id: 'cluster-1', name: 'prod-k8s', readOnly: true } as never]
      });
      render(<KubeObjectTab tab={mockTab} isActive />);
      await screen.findByText(/ready/);
      expect(screen.queryByRole('button', { name: 'Edit Replicas' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add Labels' })).toBeNull();
    });

    it('labels can be added from the page, and a Secret has no editing at all', async () => {
      render(<KubeObjectTab tab={mockTab} isActive />);
      fireEvent.click(await screen.findByRole('button', { name: 'Add Labels' }));
      // The new pair is an empty row of the Labels grid: its cells are typed into.
      const labels = () => screen.getByText(/^Labels \(/).parentElement as HTMLElement;
      const emptyCell = () =>
        Array.from(labels().querySelectorAll('.abc-grid-cell')).find(c => c.textContent === '')!;
      const type = (value: string) => {
        fireEvent.doubleClick(emptyCell());
        const input = labels().querySelector('.abc-grid-cell-input') as HTMLInputElement;
        fireEvent.change(input, { target: { value } });
        fireEvent.keyDown(input, { key: 'Enter' });
      };
      type('team');
      type('infra');
      expect(screen.getByText('1 unsaved change')).toBeTruthy();
      // The heading counts what the block shows now, not what the cluster has.
      expect(screen.getByText('Labels (1)')).toBeTruthy();
      cleanup();
      currentWatchState = {
        ...currentWatchState,
        object: {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name: 's', namespace: 'default', labels: { a: 'b' } },
          type: 'Opaque',
          data: { k: '<masked>' }
        }
      };
      render(
        <KubeObjectTab
          isActive
          tab={{
            ...mockTab,
            id: 'tab-secret',
            kubeObject: {
              group: '',
              version: 'v1',
              resource: 'secrets',
              kind: 'Secret',
              name: 's',
              namespace: 'default'
            }
          }}
        />
      );
      await screen.findByText('Keys');
      expect(screen.queryByRole('button', { name: 'Add Labels' })).toBeNull();
      const editAffordances = screen
        .queryAllByRole('button')
        .map(b => b.getAttribute('aria-label') ?? '')
        .filter(l => /^(Edit|Add|Remove|Revert) /.test(l) && l !== 'Edit YAML');
      expect(editAffordances).toEqual([]);
    });

    it('a Secret is never editable, even when its ref names only the kind', async () => {
      currentWatchState = {
        ...currentWatchState,
        object: {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name: 's', namespace: 'default' },
          type: 'Opaque',
          data: { k: '<masked>' }
        }
      };
      render(
        <KubeObjectTab
          isActive
          tab={{
            ...mockTab,
            id: 'tab-secret-kind',
            kubeObject: { kind: 'Secret', name: 's', namespace: 'default' } as never
          }}
        />
      );
      await screen.findByText('Keys');
      expect(screen.queryByRole('button', { name: 'Add Labels' })).toBeNull();
    });

    it('under <StrictMode> there is one bar for one edit', async () => {
      render(
        <StrictMode>
          <KubeObjectTab tab={mockTab} isActive />
        </StrictMode>
      );
      await edit('Replicas', '6');
      expect(screen.getAllByRole('region', { name: 'Unsaved changes' })).toHaveLength(1);
    });
  });

  describe('editing the YAML', () => {
    const yamlTab = { ...mockTab, kubeView: 'yaml' } as KubeTab;
    const editor = () =>
      screen.getByRole('textbox', { name: 'Object YAML' }) as HTMLTextAreaElement;
    const type = (text: string) => fireEvent.change(editor(), { target: { value: text } });
    const typeReplicas = (n: number) =>
      type(editor().value.replace(/replicas: \d+/, `replicas: ${n}`));

    it('typing makes the same draft the Overview makes: the bar appears, and the Overview shows the value', async () => {
      const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
      typeReplicas(8);
      const bar = screen.getByRole('region', { name: 'Unsaved changes' });
      expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
      expect(unsavedKubeEdits(mockTab.id)).toBe(1);

      rerender(<KubeObjectTab tab={mockTab} isActive />);
      expect(await screen.findByRole('button', { name: 'Edit Replicas' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Edit Replicas' }).textContent).toBe('8');
    });

    it('an Overview edit is in the YAML text when the YAML view opens', async () => {
      const { rerender } = render(<KubeObjectTab tab={mockTab} isActive />);
      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Edit Replicas' }));
      const input = screen.getByRole('textbox', { name: 'Replicas' });
      fireEvent.change(input, { target: { value: '6' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().value).toMatch(/replicas: 6/);
    });

    it('Apply… reviews the manifest the typed text makes; a comment alone is not a change', async () => {
      render(<KubeObjectTab tab={yamlTab} isActive />);
      type(`# note\n${editor().value}`);
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      typeReplicas(2);
      fireEvent.click(screen.getByRole('button', { name: 'Apply…' }));
      const proposed = await screen.findByTestId('review-proposed');
      expect(proposed.textContent).toMatch(/replicas: 2/);
      fireEvent.click(screen.getByRole('button', { name: 'pretend applied' }));
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      expect(unsavedKubeEdits(mockTab.id)).toBe(0);
      expect(currentWatchState.reload).toHaveBeenCalled();
    });

    it('typing the value back leaves nothing to apply', async () => {
      render(<KubeObjectTab tab={yamlTab} isActive />);
      typeReplicas(8);
      expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
      typeReplicas(3);
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    });

    it('Discard puts the cluster manifest back in the editor', async () => {
      render(<KubeObjectTab tab={yamlTab} isActive />);
      typeReplicas(8);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(editor().value).toMatch(/replicas: 3/);
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    });

    it('YAML that does not parse keeps the text, says why, cannot be applied, and counts as unsaved', async () => {
      render(<KubeObjectTab tab={yamlTab} isActive />);
      type('spec: [1, 2');
      expect(editor().value).toBe('spec: [1, 2');
      expect(screen.getByRole('alert').textContent).toMatch(/not valid YAML/);
      expect(screen.getByRole('button', { name: 'Apply…' }).hasAttribute('disabled')).toBe(true);
      expect(unsavedKubeEdits(mockTab.id)).toBe(1);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(editor().value).toMatch(/replicas: 3/);
      expect(unsavedKubeEdits(mockTab.id)).toBe(0);
    });

    it('the typed text, comments included, is back when the view is shown again', async () => {
      const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
      typeReplicas(8);
      type(`# keep me\n${editor().value}`);
      rerender(<KubeObjectTab tab={mockTab} isActive />);
      rerender(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().value).toMatch(/^# keep me/);
      expect(editor().value).toMatch(/replicas: 8/);
    });

    it('comments typed without a field change are restored too', async () => {
      const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
      type(`# only a note\n${editor().value}`);
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
      rerender(<KubeObjectTab tab={mockTab} isActive />);
      rerender(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().value).toMatch(/^# only a note/);
    });

    it('the Overview waits while the typed YAML has an error, so an edit there is not lost', async () => {
      const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
      type('spec: [1, 2');
      rerender(<KubeObjectTab tab={mockTab} isActive />);
      await screen.findByText(/ready/);
      expect(screen.queryByRole('button', { name: 'Edit Replicas' })).toBeNull();
      // The YAML is still where the error is fixed.
      rerender(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().readOnly).toBe(false);
    });

    it('a live update of another field reaches the text and keeps what was typed', async () => {
      const { rerender } = render(<KubeObjectTab tab={yamlTab} isActive />);
      typeReplicas(8);
      currentWatchState = {
        ...currentWatchState,
        object: {
          ...(currentWatchState.object as Record<string, unknown>),
          status: { readyReplicas: 1 }
        }
      };
      rerender(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().value).toMatch(/replicas: 8/);
      expect(editor().value).toMatch(/readyReplicas: 1/);
      expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
    });

    it('is read-only on a read-only cluster, and says why', async () => {
      useKubeStore.setState({
        clusters: [{ id: 'cluster-1', name: 'prod-k8s', readOnly: true } as never]
      });
      render(<KubeObjectTab tab={yamlTab} isActive />);
      expect(editor().readOnly).toBe(true);
      expect(screen.getByText(/Read-only: This cluster is read-only/)).toBeTruthy();
    });
  });
});
