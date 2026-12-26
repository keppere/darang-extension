// @vitest-environment happy-dom
import { StrictMode, Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: (_target, prop) => (prop === 'then' ? undefined : deepProxy),
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

const { openMock, saveAsMock, alertMock, setTabFilePathMock, focusHostTabMock } = vi.hoisted(
  () => ({
    openMock: vi.fn(),
    saveAsMock: vi.fn((..._args: unknown[]) => Promise.resolve(undefined)),
    alertMock: vi.fn((..._args: unknown[]) => Promise.resolve(undefined)),
    setTabFilePathMock: vi.fn(),
    focusHostTabMock: vi.fn()
  })
);

vi.mock('@ext/notebook/renderer/notebookFileApi', () => ({
  notebookFileApi: {
    open: () => openMock(),
    saveAs: (...args: unknown[]) => saveAsMock(...args),
    save: vi.fn().mockResolvedValue(undefined)
  }
}));

const openExtensionTabMock = vi.fn((..._args: unknown[]) => 'nb-tab-new');
const getHostTabsMock = vi.fn(() => []);
const getHostDocumentTabMock = vi.fn();

vi.mock('@host/renderer/cloudDocuments', () => ({
  focusHostTab: (tabId: string) => focusHostTabMock(tabId),
  getHostDocumentTab: (tabId: string) => getHostDocumentTabMock(tabId),
  getHostTabs: () => getHostTabsMock(),
  openHostExtensionTab: (...args: unknown[]) => openExtensionTabMock(...args),
  setHostTabFilePath: (tabId: string, filePath: string) => setTabFilePathMock(tabId, filePath),
  registerDocumentFlusher: () => () => {},
  useHostTab: () => undefined,
  useCloudDocuments: () => [],
  useCloudDocumentById: () => undefined,
  useCloudHasLoaded: () => true,
  useCloudDocumentsAndFolders: () => ({ documents: [], folderTree: null }),
  useHostTabs: () => [],
  useHostTabsSummary: <T,>(sel: (tabs: never[]) => T) => sel([]),
  useActiveHostTabId: () => null,
  getActiveHostTabId: () => null,
  getHostCloudDocuments: () => [],
  useAuthLoading: () => false,
  useCloudSyncStatus: () => ({ hasLoaded: true, error: null }),
  loadCloudDocuments: async () => undefined,
  renameHostTab: vi.fn(),
  setHostTabCloudDocumentId: vi.fn(),
  getCloudSyncState: () => ({ documents: [], hasLoaded: true, loading: false, error: null }),
  upsertCloudDocument: vi.fn(),
  isCloudDocumentBeingDeleted: () => false,
  isHostSyncOrAuthBusy: () => false,
  createCloudDocumentRecord: vi.fn(),
  updateCloudDocumentRecord: vi.fn(),
  pushDocumentConflictNotice: vi.fn()
}));

vi.mock('@host/renderer/uiState', () => ({
  alertHostDialog: (...args: unknown[]) => alertMock(...args),
  confirmHostDialog: vi.fn().mockResolvedValue(true),
  useThemeMode: () => 'dark-dimmed',
  useIsModalOpen: () => false,
  addHostWorkspaceTool: vi.fn()
}));

vi.mock('@host/renderer/files', () => ({
  showSaveFileDialog: vi.fn(),
  openLocalFileWithDialog: vi.fn(),
  readLocalFile: vi.fn(),
  writeLocalFile: vi.fn(),
  openExternalUrl: vi.fn().mockResolvedValue(undefined)
}));

import type { AnyDocumentKindUi } from '@host/renderer/documentKinds';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { AnyTabKindDef, TabKindDef } from '@host/renderer/tabKinds';
import {
  getKnownPageTitle,
  clearKnownPageTitleCache
} from '@ext/notebook/renderer/notebookPageTitleCache';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { useNotebookStore } from './notebook.store';
import { notebookRenderer } from './index';

describe('notebookRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearKnownPageTitleCache();
    useNotebookStore.setState({
      notebooks: {},
      savedHashes: {},
      loadErrors: {},
      saveErrors: {},
      editorStates: {},
      pendingTitleFocusTabIds: {}
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('registers tab kind (with migrateV1), document kind, app effect, ai actions, and menu actions', async () => {
    const tabKinds: AnyTabKindDef[] = [];
    const documentKinds: AnyDocumentKindUi[] = [];
    const appEffects: unknown[] = [];
    const aiActions: string[] = [];
    const menuActions = new Map<string, () => void | Promise<void>>();

    const ctx: RendererContext = {
      log: { child: () => ctx.log } as never,
      tabKinds: {
        register: def => {
          tabKinds.push(def);
          return { dispose: () => {} };
        }
      },
      tabs: { open: () => 'tab-1', guardClose: () => ({ dispose: () => {} }) },
      launcherApps: { register: () => ({ dispose: () => {} }) },
      documentKinds: {
        register: def => {
          documentKinds.push(def);
          return { dispose: () => {} };
        }
      },
      appEffects: {
        register: comp => {
          appEffects.push(comp);
          return { dispose: () => {} };
        }
      },
      keyOwnership: { register: () => ({ dispose: () => {} }) },
      aiActions: {
        register: type => {
          aiActions.push(type);
          return { dispose: () => {} };
        }
      },
      notebookBlocks: { register: () => ({ dispose: () => {} }) },
      widgetSources: { register: () => ({ dispose: () => {} }) },
      menuActions: {
        register: (id, handler) => {
          menuActions.set(id, handler);
          return { dispose: () => {} };
        }
      },
      dialects: { register: () => ({ dispose: () => {} }) },
      kinds: { register: () => ({ dispose: () => {} }) },
      sidebarSections: { register: () => ({ dispose: () => {} }) },
      shared: { register: () => ({ dispose: () => {} }) }
    };

    notebookRenderer.activate(ctx);

    expect(tabKinds).toHaveLength(1);
    const tabDef = tabKinds[0] as TabKindDef<'notebook'>;
    expect(tabDef.id).toBe('notebook');
    expect(tabDef.persisted).toBe(true);
    expect(tabDef.migrateV1?.({ isNotebookTab: false })).toBeUndefined();
    expect(tabDef.migrateV1?.({ isNotebookTab: true })).toEqual({});
    expect(tabDef.migrateV1?.({ isNotebookTab: true, cloudDocumentId: 'doc-1' })).toEqual({
      docId: 'doc-1'
    });
    expect(tabDef.migrateV1?.({ isNotebookTab: true, filePath: '/tmp/a.dnb' })).toEqual({
      filePath: '/tmp/a.dnb'
    });
    expect(
      tabDef.migrateV1?.({ isNotebookTab: true, cloudDocumentId: 'doc-1', filePath: '/tmp/a.dnb' })
    ).toEqual({ docId: 'doc-1', filePath: '/tmp/a.dnb' });

    expect(documentKinds).toHaveLength(1);
    const docUi = documentKinds[0];
    expect(docUi.id).toBe('notebook');
    expect(docUi.autosaves).toBe(true);
    expect(docUi.supportsManualSave).toBe(false);
    expect(docUi.readForAi).toBe(true);
    expect(docUi.createTabPayload('d1')).toEqual({ docId: 'd1' });
    expect(
      (
        docUi as { docIdFromPayload?: (p: { docId?: string }) => string | undefined }
      ).docIdFromPayload?.({ docId: 'd1' })
    ).toBe('d1');
    expect(
      (
        docUi as { docIdFromPayload?: (p: { docId?: string }) => string | undefined }
      ).docIdFromPayload?.({})
    ).toBeUndefined();
    expect(
      (
        docUi as { filePathFromPayload?: (p: { filePath?: string }) => string | undefined }
      ).filePathFromPayload?.({ filePath: '/tmp/n.dnb' })
    ).toBe('/tmp/n.dnb');

    // Sync/title hooks
    docUi.onCloudDocumentsLoaded?.([
      {
        id: 'd-1',
        userId: 'u1',
        name: 'Loaded Title',
        type: 'notebook',
        content: '{}',
        createdAt: '',
        updatedAt: ''
      }
    ]);
    expect(getKnownPageTitle('d-1')).toBe('Loaded Title');

    docUi.onCloudDocumentChanged?.({
      id: 'd-2',
      userId: 'u1',
      name: 'Updated Title',
      type: 'notebook',
      content: '{}',
      createdAt: '',
      updatedAt: ''
    });
    expect(getKnownPageTitle('d-2')).toBe('Updated Title');

    expect(appEffects).toHaveLength(1);
    expect(aiActions).toEqual([
      'create_notebook',
      'append_notebook_markdown',
      'replace_notebook_markdown',
      'edit_notebook_markdown',
      'clear_notebook',
      'create_notebook_subpage',
      'insert_notebook_page_link'
    ]);
    expect([...menuActions.keys()]).toEqual(['new-notebook', 'open-notebook']);

    // new-notebook
    await menuActions.get('new-notebook')?.();
    expect(openExtensionTabMock).toHaveBeenCalledWith('notebook', {});
    expect(useNotebookStore.getState().notebooks['nb-tab-new']).toBeDefined();

    // open-notebook with valid .dnb
    const fileDoc = createEmptyNotebookV2('Opened Note', '2026-01-01T00:00:00.000Z');
    openMock.mockResolvedValueOnce({
      filePath: '/tmp/opened.dnb',
      content: JSON.stringify(fileDoc)
    });
    await menuActions.get('open-notebook')?.();
    expect(openExtensionTabMock).toHaveBeenCalledWith(
      'notebook',
      { filePath: '/tmp/opened.dnb' },
      { title: 'Opened Note', filePath: '/tmp/opened.dnb' }
    );

    // open-notebook when already open focuses existing tab instead of opening duplicate
    getHostTabsMock.mockReturnValueOnce([
      {
        id: 'existing-nb',
        title: 'Opened Note',
        connectionId: '',
        filePath: '/tmp/opened.dnb',
        extension: { kind: 'notebook', payload: { filePath: '/tmp/opened.dnb' } }
      } as never
    ]);
    openMock.mockResolvedValueOnce({ filePath: '/tmp/opened.dnb', content: '{}' });
    await menuActions.get('open-notebook')?.();
    expect(focusHostTabMock).toHaveBeenCalledWith('existing-nb');

    // StrictMode render of the lazy tab wrapper
    const Comp = tabDef.component;
    render(
      <StrictMode>
        <Suspense fallback={<span>loading</span>}>
          <Comp tabId="missing-tab" isActive={true} payload={{}} />
        </Suspense>
      </StrictMode>
    );
    expect(await screen.findByText('Loading notebook…', {}, { timeout: 5000 })).toBeDefined();
  });
});
