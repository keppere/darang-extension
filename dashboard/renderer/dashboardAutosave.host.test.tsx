// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardDocument } from '@shared/types/query.types';

const bridge = vi.hoisted(() => ({
  update: vi.fn(),
  create: vi.fn(),
  writeFile: vi.fn(),
  prompt: vi.fn()
}));

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: { write: (req: unknown) => ({ run: () => bridge.writeFile(req) }) },
    sync: {
      loadTabs: vi.fn().mockResolvedValue({ success: true, data: null }),
      clearTempOutput: () => ({ run: () => undefined }),
      updateDocument: (...args: unknown[]) => ({ run: () => bridge.update(...args) }),
      createDocument: (...args: unknown[]) => ({ run: () => bridge.create(...args) })
    }
  },
  invoke: async (req: { run?: () => unknown } | undefined) => req?.run?.()
}));

const { activateRendererExtensions } = await import('@host/renderer/lifecycle');
const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useTabsStore } = await import('@renderer/store/tabs.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useDialogStore } = await import('@renderer/store/dialog.store');
const { useAuthStore } = await import('@renderer/store/auth.store');
const { flushAllDocuments } = await import('@renderer/utils/documentFlusher');
const { useDashboardStore } = await import('./dashboard.store');
const { useDashboardInitializer } = await import('./useDashboardInitializer');
const { DashboardSaveError } = await import('./DashboardSaveError');
const {
  DASHBOARD_AUTOSAVE_DEBOUNCE_MS,
  DASHBOARD_AUTOSAVE_MAX_WAIT_MS,
  flushDashboardAutosave,
  saveDashboardAs
} = await import('./dashboardAutosave');

type EditorTab = ReturnType<typeof useTabsStore.getState>['tabs'][number];
activateRendererExtensions(RENDERER_EXTENSIONS);

const TAB = 'tab-1';
const store = () => useDashboardStore.getState();

const savedDoc: DashboardDocument = {
  version: 2,
  metadata: {
    title: 'Sales',
    defaultConnectionId: 'c1',
    defaultDatabase: 'shop',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  },
  widgets: [{ id: 'w1', title: 'Orders', type: 'line', sql: 'SELECT 1', x: 0, y: 0, w: 6, h: 3 }]
};
/** What is stored: written by an older version, so not what `serializeDashboard` would write now. */
const savedText = JSON.stringify(savedDoc, null, 1);

const record = (id: string, name: string, content: string) => ({
  id,
  userId: 'u1',
  name,
  type: 'dashboard',
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z'
});

function openTab(over: Partial<EditorTab> = {}): void {
  useTabsStore.setState({
    tabs: [
      {
        id: TAB,
        title: 'Sales',
        extension: {
          kind: 'dashboard',
          payload: { docId: over.cloudDocumentId, filePath: over.filePath, mode: 'edit' }
        },
        sql: '',
        connectionId: '',
        pendingEdits: [],
        pendingDeletes: [],
        pendingInserts: [],
        parameterValues: {},
        ...over
      } as unknown as EditorTab
    ],
    activeTabId: TAB
  });
}

function openSaved(): void {
  openTab({ cloudDocumentId: 'doc-1' });
  store().loadDashboard(TAB, savedDoc, savedText);
}

const rename = (title: string) => store().updateWidgetConfig(TAB, 'w1', { title });
const titleIn = (content: unknown) =>
  (JSON.parse(String(content)) as DashboardDocument).widgets[0].title;
const updateContents = () => bridge.update.mock.calls.map(call => call[2] as string);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function AutosaveHost() {
  useDashboardInitializer(true);
  return null;
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  useDashboardStore.setState({
    dashboards: {},
    savedHashes: {},
    savedTexts: {},
    saveErrors: {},
    loadErrors: {},
    history: {}
  });
  useAuthStore.setState({ loading: false });
  useCloudStore.setState({ documents: [], hasLoaded: true, error: null });
  bridge.update.mockImplementation(async (id: string, _name: unknown, content: string) =>
    record(id, 'Sales', content)
  );
  bridge.create.mockImplementation(
    async (
      name: string,
      _type: string,
      content: string,
      _conn: unknown,
      _db: unknown,
      id?: string
    ) => record(id ?? 'new-doc', name, content)
  );
  bridge.writeFile.mockResolvedValue(undefined);
  useDialogStore.setState({ prompt: bridge.prompt } as never);
  render(
    <StrictMode>
      <AutosaveHost />
    </StrictMode>
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('dashboard autosave', () => {
  it('saves an edit once, shortly after it, also under StrictMode', async () => {
    openSaved();
    rename('Orders per day');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS - 1);
    expect(bridge.update).not.toHaveBeenCalled();

    await wait(1);
    expect(bridge.update).toHaveBeenCalledTimes(1);
    expect(titleIn(updateContents()[0])).toBe('Orders per day');
    expect(store().isDirty(TAB)).toBe(false);
  });

  it('sends the text it started from and no name, so it undoes neither an edit nor a rename made elsewhere', async () => {
    openSaved();
    rename('First');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    rename('Second');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);

    const [first, second] = bridge.update.mock.calls;
    expect(first.slice(0, 2)).toEqual(['doc-1', undefined]);
    expect(first[5]).toBe(savedText);
    expect(second[5]).toBe(first[2]);
  });

  it('saves during a long run of edits instead of waiting for it to end', async () => {
    openSaved();
    const step = DASHBOARD_AUTOSAVE_DEBOUNCE_MS / 2;
    for (let elapsed = 0; elapsed < DASHBOARD_AUTOSAVE_MAX_WAIT_MS; elapsed += step) {
      rename(`Edit at ${elapsed}`);
      await wait(step);
    }
    expect(bridge.update).toHaveBeenCalledTimes(1);
  });

  it('does not save a dashboard that was only opened, or whose widgets ran', async () => {
    openSaved();
    store().setWidgetRunning(TAB, 'w1', true);
    store().setWidgetOutput(TAB, 'w1', { rows: [{ n: 1 }], fields: [], executionTimeMs: 1 });
    store().setWidgetError(TAB, 'w1', 'timeout');
    await wait(DASHBOARD_AUTOSAVE_MAX_WAIT_MS);

    expect(bridge.update).not.toHaveBeenCalled();
  });

  it('saves undo and redo like any other edit', async () => {
    openSaved();
    rename('Changed');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    store().undo(TAB);
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    store().redo(TAB);
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);

    expect(updateContents().map(titleIn)).toEqual(['Changed', 'Orders', 'Changed']);
  });

  it('keeps one write in flight, and saves an edit made during it afterwards', async () => {
    openSaved();
    const first = deferred<ReturnType<typeof record>>();
    bridge.update.mockReturnValueOnce(first.promise);
    rename('First');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    rename('Second');
    await wait(DASHBOARD_AUTOSAVE_MAX_WAIT_MS);
    expect(bridge.update).toHaveBeenCalledTimes(1);

    first.resolve(record('doc-1', 'Sales', updateContents()[0]));
    await wait(0);
    expect(updateContents().map(titleIn)).toEqual(['First', 'Second']);
    expect(bridge.update.mock.calls[1][5]).toBe(updateContents()[0]);
    expect(store().isDirty(TAB)).toBe(false);
  });

  it('saves an undo made while the edit it takes back is being written', async () => {
    openSaved();
    const first = deferred<ReturnType<typeof record>>();
    bridge.update.mockReturnValueOnce(first.promise);
    rename('Taken back');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    act(() => store().undo(TAB));
    first.resolve(record('doc-1', 'Sales', updateContents()[0]));
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);

    expect(updateContents().map(titleIn)).toEqual(['Taken back', 'Orders']);
    expect(store().isDirty(TAB)).toBe(false);
  });

  it('shows why a save failed, keeps the edit, and clears it when Retry works', async () => {
    render(<DashboardSaveError tabId={TAB} />);
    openSaved();
    bridge.update.mockRejectedValueOnce(new Error('disk full'));
    rename('Kept');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    expect(screen.getByTestId('dashboard-save-error').textContent).toContain('disk full');
    expect(store().isDirty(TAB)).toBe(true);

    fireEvent.click(screen.getByTestId('dashboard-save-retry'));
    await wait(0);
    expect(titleIn(updateContents()[1])).toBe('Kept');
    expect(screen.queryByTestId('dashboard-save-error')).toBeNull();
  });
});

describe('where a dashboard is saved', () => {
  it('gives a new dashboard its document on the first edit, without asking for a name', async () => {
    openTab({ title: 'Untitled Dashboard' });
    store().createDashboard(TAB, 'c1', 'shop');
    await wait(DASHBOARD_AUTOSAVE_MAX_WAIT_MS);
    expect(bridge.create).not.toHaveBeenCalled();

    store().addWidget(TAB, 'line', { connectionId: 'c1', database: 'shop' });
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    expect(bridge.create.mock.calls[0]).toEqual([
      'Untitled Dashboard',
      'dashboard',
      expect.any(String),
      'c1',
      'shop',
      undefined
    ]);
    expect(useTabsStore.getState().tabs[0].cloudDocumentId).toBe('new-doc');

    store().addWidget(TAB, 'bar');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    expect(bridge.create).toHaveBeenCalledTimes(1);
    expect(bridge.update.mock.calls[0][0]).toBe('new-doc');
  });

  it('writes a file-backed dashboard to its file', async () => {
    openTab({ filePath: '/tmp/sales.ddb' });
    store().loadDashboard(TAB, savedDoc, savedText);
    rename('In the file');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);

    const { filePath, content } = bridge.writeFile.mock.calls[0][0];
    expect(filePath).toBe('/tmp/sales.ddb');
    expect(titleIn(content)).toBe('In the file');
    expect(bridge.create).not.toHaveBeenCalled();
  });

  it('brings back, under the same id, a document that was deleted elsewhere while it was edited', async () => {
    openSaved();
    bridge.update.mockRejectedValueOnce(new Error('Document not found: doc-1'));
    rename('Still here');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);

    expect(bridge.create.mock.calls[0][5]).toBe('doc-1');
    expect(store().isDirty(TAB)).toBe(false);
  });

  it('Save As leaves the original with its edits and goes on in the copy', async () => {
    openSaved();
    rename('Edited');
    bridge.prompt.mockResolvedValue('Sales copy');
    await act(() => saveDashboardAs(TAB));

    expect(titleIn(updateContents()[0])).toBe('Edited');
    expect(bridge.create.mock.calls[0][0]).toBe('Sales copy');
    expect(useTabsStore.getState().tabs[0]).toMatchObject({
      title: 'Sales copy',
      cloudDocumentId: 'new-doc'
    });
    rename('In the copy');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    expect(bridge.update.mock.calls[1][0]).toBe('new-doc');
  });

  it('Save As of a file goes on in the document, not in the file', async () => {
    openTab({ filePath: '/tmp/readonly.ddb' });
    store().loadDashboard(TAB, savedDoc, savedText);
    bridge.writeFile.mockRejectedValue(new Error('EACCES'));
    rename('Rescued');
    bridge.prompt.mockResolvedValue('Copy');
    await act(() => saveDashboardAs(TAB));
    expect(titleIn(bridge.create.mock.calls[0][2])).toBe('Rescued');
    expect(store().saveErrors[TAB]).toBeUndefined();

    bridge.writeFile.mockClear();
    rename('Later');
    await wait(DASHBOARD_AUTOSAVE_DEBOUNCE_MS);
    expect(bridge.writeFile).not.toHaveBeenCalled();
    expect(bridge.update.mock.calls[0][0]).toBe('new-doc');
  });
});

describe('flushing', () => {
  it('saves a pending edit before the tab closes, and lets go of the dashboard', async () => {
    openSaved();
    rename('Last edit');
    void useTabsStore.getState().closeTab(TAB);
    await wait(0);

    expect(titleIn(updateContents()[0])).toBe('Last edit');
    expect(useTabsStore.getState().tabs.some(t => t.id === TAB)).toBe(false);
    expect(store().dashboards[TAB]).toBeUndefined();
    await wait(DASHBOARD_AUTOSAVE_MAX_WAIT_MS);
    expect(bridge.update).toHaveBeenCalledTimes(1);
  });

  it('keeps the tab open when that save fails and the user cancels', async () => {
    const choice = vi.fn().mockResolvedValue('cancel');
    useDialogStore.setState({ choice } as never);
    openSaved();
    bridge.update.mockRejectedValue(new Error('disk full'));
    rename('Would be lost');
    void useTabsStore.getState().closeTab(TAB);
    await wait(0);

    expect(choice.mock.calls[0][0]).toMatchObject({ title: 'Could not save dashboard' });
    expect(store().isDirty(TAB)).toBe(true);
    expect(useTabsStore.getState().tabs.some(t => t.id === TAB)).toBe(true);
  });

  it('flushes before the app closes or sync reloads, and rejects when it cannot save', async () => {
    openSaved();
    rename('Flushed');
    await act(() => flushAllDocuments());
    expect(titleIn(updateContents()[0])).toBe('Flushed');

    bridge.update.mockRejectedValue(new Error('disk full'));
    rename('Not flushed');
    await expect(flushAllDocuments()).rejects.toThrow('disk full');
  });

  it('saves an edit made while the flush was writing before it resolves', async () => {
    openSaved();
    const first = deferred<ReturnType<typeof record>>();
    bridge.update.mockReturnValueOnce(first.promise);
    rename('First');
    const flushed = flushDashboardAutosave(TAB);
    await wait(0);
    rename('Second');
    first.resolve(record('doc-1', 'Sales', updateContents()[0]));
    await flushed;

    expect(updateContents().map(titleIn)).toEqual(['First', 'Second']);
  });
});
