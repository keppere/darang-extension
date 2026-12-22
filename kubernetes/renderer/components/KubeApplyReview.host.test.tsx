// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  write: vi.fn(),
  confirmChange: vi.fn(),
  sendChange: vi.fn(),
  createDiffEditor: vi.fn(() => ({ setModel: vi.fn(), dispose: vi.fn() })),
  createModel: vi.fn(() => ({ dispose: vi.fn() }))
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
vi.mock('@renderer/store/ui.store', () => ({
  useUIStore: (select: (s: { computedTheme: string }) => unknown) =>
    select({ computedTheme: 'dark-dimmed' })
}));
vi.mock('@renderer/utils/theme', () => ({ getMonacoTheme: () => 'vs-dark' }));
vi.mock('../kube.api', () => ({ kubeApi: { write: mocks.write } }));
vi.mock('../changeObject', () => ({
  confirmChange: mocks.confirmChange,
  sendChange: mocks.sendChange
}));
vi.mock('@renderer/components/editor/monacoSetup', () => ({
  configureMonaco: vi.fn(),
  safeDisposeEditor: vi.fn()
}));
vi.mock('monaco-editor', () => ({
  editor: { createDiffEditor: mocks.createDiffEditor, createModel: mocks.createModel }
}));

import { KubeApplyReview, withoutManagedFields } from './KubeApplyReview';

const ref = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  namespace: 'default',
  name: 'web'
};
const ORIGINAL = 'spec:\n  replicas: 3\n';
const PROPOSED = 'spec:\n  replicas: 5\n';

function renderReview(props: Partial<Parameters<typeof KubeApplyReview>[0]> = {}) {
  const onApplied = vi.fn();
  const onCancel = vi.fn();
  render(
    <KubeApplyReview
      clusterId="c1"
      object={ref}
      original={ORIGINAL}
      proposed={PROPOSED}
      onApplied={onApplied}
      onCancel={onCancel}
      {...props}
    />
  );
  return { onApplied, onCancel };
}

describe('withoutManagedFields', () => {
  it('drops the bookkeeping the cluster does not answer with, and nothing else', () => {
    const yaml =
      'metadata:\n  name: web\n  managedFields:\n    - manager: kubectl\nspec:\n  replicas: 3\n';
    expect(withoutManagedFields(yaml)).toBe('metadata:\n  name: web\nspec:\n  replicas: 3\n');
    expect(withoutManagedFields(ORIGINAL)).toBe(ORIGINAL);
    expect(withoutManagedFields('not: [valid')).toBe('not: [valid');
  });
});

describe('KubeApplyReview', () => {
  beforeEach(() => {
    mocks.write.mockReset();
    mocks.confirmChange.mockReset();
    mocks.sendChange.mockReset();
    mocks.createDiffEditor.mockClear();
  });
  afterEach(cleanup);

  it('asks the server for a dry run of the proposed text, from the original', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    renderReview();
    await screen.findByText(/What the cluster would make of it/);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledWith({
      id: 'c1',
      action: { type: 'apply', ref, yaml: PROPOSED, original: ORIGINAL, dryRun: true }
    });
    await waitFor(() => expect(mocks.createDiffEditor).toHaveBeenCalled());
  });

  it('applies for real only after the person confirms, then reports it', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    mocks.confirmChange.mockResolvedValue({});
    mocks.sendChange.mockResolvedValue({ yaml: PROPOSED });
    const { onApplied } = renderReview();
    const apply = await screen.findByRole('button', { name: 'Apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(mocks.sendChange).toHaveBeenCalledWith(
      'c1',
      { type: 'apply', ref, yaml: PROPOSED, original: ORIGINAL, dryRun: false },
      undefined
    );
  });

  it('sends nothing when the confirmation is refused, and stays open', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    mocks.confirmChange.mockResolvedValue(null);
    const { onApplied } = renderReview();
    const apply = await screen.findByRole('button', { name: 'Apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await act(async () => undefined);
    expect(mocks.sendChange).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy();
  });

  it('keeps the review open when the cluster refuses the change', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    mocks.confirmChange.mockResolvedValue({});
    mocks.sendChange.mockResolvedValue(null);
    const { onApplied } = renderReview();
    const apply = await screen.findByRole('button', { name: 'Apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(mocks.sendChange).toHaveBeenCalled());
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('does not stay stuck when applying throws', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    mocks.confirmChange.mockResolvedValue({});
    mocks.sendChange.mockRejectedValue(new Error('the connection dropped'));
    renderReview();
    const apply = await screen.findByRole('button', { name: 'Apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    expect((await screen.findByRole('alert')).textContent).toMatch(/connection dropped/);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
  });

  it('hides managedFields in the cluster’s answer too, so an unchanged object reads as unchanged', async () => {
    mocks.write.mockResolvedValue({
      yaml: 'metadata:\n  name: web\n  managedFields:\n    - manager: x\nspec:\n  replicas: 3\n'
    });
    renderReview({ original: 'metadata:\n  name: web\nspec:\n  replicas: 3\n' });
    await screen.findByText('The cluster would not change anything');
  });

  it('shows the cluster’s refusal of the dry run and offers no Apply', async () => {
    mocks.write.mockRejectedValue(new Error('spec.selector: field is immutable'));
    const { onCancel } = renderReview();
    expect((await screen.findByRole('alert')).textContent).toMatch(/field is immutable/);
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(mocks.createDiffEditor).not.toHaveBeenCalled();
  });

  it('says so, and cannot apply, when the cluster would not change anything', async () => {
    mocks.write.mockResolvedValue({ yaml: ORIGINAL });
    renderReview();
    await screen.findByText('The cluster would not change anything');
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('shows the manifest without managedFields on the left, but patches from the original it was given', async () => {
    const withManaged =
      'metadata:\n  name: web\n  managedFields:\n    - manager: kubectl\nspec:\n  replicas: 3\n';
    mocks.write.mockResolvedValue({ yaml: 'metadata:\n  name: web\nspec:\n  replicas: 5\n' });
    renderReview({ original: withManaged });
    await screen.findByText(/What the cluster would make of it/);
    expect(mocks.write.mock.calls[0][0].action.original).toBe(withManaged);
    const shown = (mocks.createModel.mock.calls as unknown as string[][]).map(call => call[0]);
    expect(shown[0]).not.toContain('managedFields');
  });

  it('Cancel calls onCancel', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    const { onCancel } = renderReview();
    await screen.findByText(/What the cluster would make of it/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('under StrictMode shows one review and the last dry run wins', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    render(
      <StrictMode>
        <KubeApplyReview
          clusterId="c1"
          object={ref}
          original={ORIGINAL}
          proposed={PROPOSED}
          onApplied={vi.fn()}
          onCancel={vi.fn()}
        />
      </StrictMode>
    );
    await screen.findByText(/What the cluster would make of it/);
    expect(screen.getAllByRole('button', { name: 'Apply' })).toHaveLength(1);
  });

  it('conflicts={0} renders no notice and the plain Apply wording', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    renderReview({ conflicts: 0 });
    await screen.findByText(/What the cluster would make of it/);
    expect(screen.queryByText(/The cluster changed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Overwrite and apply' })).toBeNull();
  });

  it('conflicts={1} says "1 value ... editing it", not "them"', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    renderReview({ conflicts: 1 });
    await screen.findByText(/What the cluster would make of it/);
    expect(
      await screen.findByText(
        "The cluster changed 1 value after you started editing it. Applying puts your value there, replacing the cluster's. The left side of the diff is what the cluster has now."
      )
    ).toBeTruthy();
  });

  it('conflicts={2} renders the notice with "2 values" and the "Overwrite and apply" wording', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    renderReview({ conflicts: 2 });
    await screen.findByText(/What the cluster would make of it/);
    const notice = await screen.findByText(
      "The cluster changed 2 values after you started editing them. Applying puts your value there, replacing the cluster's. The left side of the diff is what the cluster has now."
    );
    expect(notice).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Overwrite and apply' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('confirm with conflicts calls the same write with the same patch and "Overwrite and apply" confirm text', async () => {
    mocks.write.mockResolvedValue({ yaml: PROPOSED });
    mocks.confirmChange.mockResolvedValue({});
    mocks.sendChange.mockResolvedValue({ yaml: PROPOSED });
    const { onApplied } = renderReview({ conflicts: 2 });
    const apply = await screen.findByRole('button', { name: 'Overwrite and apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    expect(mocks.confirmChange).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ confirmText: 'Overwrite and apply' })
    );
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(mocks.sendChange).toHaveBeenCalledWith(
      'c1',
      { type: 'apply', ref, yaml: PROPOSED, original: ORIGINAL, dryRun: false },
      undefined
    );
  });
});
