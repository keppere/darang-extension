// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const okp = <T>(data: T) => Promise.resolve({ success: true, data });
  w.window.electron = {
    sync: {
      loadTabs: () => okp(null),
      saveTabs: () => okp(undefined),
      loadTempOutput: () => okp(null),
      saveTempOutput: () => okp(undefined),
      clearTempOutput: () => okp(undefined)
    }
  };
});

const createDocApiMock = vi.fn();
const updateDocApiMock = vi.fn();

vi.mock('@renderer/bridge/api', () => ({
  api: {
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null),
      saveTabs: vi.fn().mockResolvedValue(undefined),
      loadTempOutput: vi.fn().mockResolvedValue(null),
      saveTempOutput: vi.fn().mockResolvedValue(undefined),
      clearTempOutput: vi.fn().mockResolvedValue(undefined),
      createDocument: (...args: unknown[]) => createDocApiMock(...args),
      updateDocument: (...args: unknown[]) => updateDocApiMock(...args)
    }
  },
  invoke: async (p: unknown) => p
}));

import {
  getHostDocumentTab,
  openHostCloudDocumentTab,
  openHostExtensionTab
} from '@host/renderer/cloudDocuments';
import { createEmptyNotebookV2, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { readNotebookAiContent } from '@ext/notebook/renderer/notebookAiContext';
import {
  appendNotebookMarkdownAiHandler,
  clearNotebookAiHandler,
  createNotebookAiHandler,
  createNotebookSubpageAiHandler,
  editNotebookMarkdownAiHandler,
  insertNotebookPageLinkAiHandler,
  replaceNotebookMarkdownAiHandler,
  runNotebookAiAction
} from '@ext/notebook/renderer/notebookAiActions';
import { cancelNotebookAutosave } from '@ext/notebook/renderer/notebookAutosave';
import { getKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

describe('AI notebook actions and context reader (v2 Markdown)', () => {
  const openedTabIds: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    openedTabIds.length = 0;
    useCloudStore.setState({ documents: [], folderTree: null, sortOrders: {}, error: null });
    useTabsStore.setState({ tabs: [], activeTabId: null });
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
    for (const tabId of openedTabIds) {
      cancelNotebookAutosave(tabId);
    }
    for (const tab of useTabsStore.getState().tabs) {
      cancelNotebookAutosave(tab.id);
    }
  });

  it('creates a v2 notebook tab populated with parsed Markdown', async () => {
    const out = await createNotebookAiHandler.run(
      {
        type: 'create_notebook',
        title: '  Latency Note  ',
        markdown: '# Findings\n\n```sql\nSELECT 1;\n```'
      },
      { connId: '', db: '' }
    );
    expect(out).toMatchObject({ tabId: expect.any(String) });
    const tabId = (out as { tabId: string }).tabId;
    openedTabIds.push(tabId);
    const doc = useNotebookStore.getState().getDocument(tabId);
    expect(doc?.version).toBe(2);
    expect(doc?.title).toBe('Latency Note');
    const md = serializeNotebookMarkdown(doc!.doc);
    expect(md).toContain('# Findings');
    expect(md).toContain('SELECT 1;');
  });

  it('appends Markdown to active/targeted notebook, auto-opens when tabId omitted, and rejects missing explicit tabId', async () => {
    const existingId = openHostExtensionTab('notebook', {}, { title: 'Existing' });
    openedTabIds.push(existingId);
    useNotebookStore.getState().createNotebook(existingId, 'Existing');

    await appendNotebookMarkdownAiHandler.run(
      { type: 'append_notebook_markdown', tabId: existingId, markdown: '## Appended\n\n- item' },
      { connId: '', db: '' }
    );
    expect(
      serializeNotebookMarkdown(useNotebookStore.getState().getDocument(existingId)!.doc)
    ).toContain('## Appended');

    useTabsStore.setState({ tabs: [], activeTabId: null });
    const fallback = await runNotebookAiAction(
      { type: 'append_notebook_markdown', markdown: 'Fresh note' },
      { connId: '', db: '' }
    );
    const fallbackId = (fallback as { tabId: string }).tabId;
    openedTabIds.push(fallbackId);
    expect(fallbackId).not.toBe(existingId);
    expect(
      serializeNotebookMarkdown(useNotebookStore.getState().getDocument(fallbackId)!.doc)
    ).toContain('Fresh note');

    await expect(
      runNotebookAiAction(
        { type: 'append_notebook_markdown', tabId: 'missing-tab', markdown: 'Fail' },
        { connId: '', db: '' }
      )
    ).rejects.toThrow(/not a notebook tab/i);
  });

  it('replaces notebook markdown and optionally updates title, and clears notebook cleanly', async () => {
    const tabId = openHostExtensionTab('notebook', {}, { title: 'Draft Note' });
    openedTabIds.push(tabId);
    useNotebookStore.getState().createNotebook(tabId, 'Draft Note');
    useNotebookStore.getState().setNotebookDoc(tabId, parseNotebookMarkdown('# Old\n\nStale body'));

    await replaceNotebookMarkdownAiHandler.run(
      {
        type: 'replace_notebook_markdown',
        tabId,
        title: 'Final Note',
        markdown: '# Fresh\n\nUpdated body'
      },
      { connId: '', db: '' }
    );
    const updated = useNotebookStore.getState().getDocument(tabId);
    expect(updated?.title).toBe('Final Note');
    expect(getHostDocumentTab(tabId)?.title).toBe('Final Note');
    expect(serializeNotebookMarkdown(updated!.doc)).toContain('# Fresh');
    expect(serializeNotebookMarkdown(updated!.doc)).not.toContain('Stale body');

    await clearNotebookAiHandler.run({ type: 'clear_notebook', tabId }, { connId: '', db: '' });
    expect(useNotebookStore.getState().getDocument(tabId)?.doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }]
    });
  });

  it('edits sections and text while preserving existing page blocks', async () => {
    const tabId = openHostExtensionTab('notebook', {}, { title: 'Editable' });
    openedTabIds.push(tabId);
    useNotebookStore.getState().createNotebook(tabId, 'Editable');
    useNotebookStore.getState().setNotebookDoc(tabId, {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'TODO item' }] },
        { type: 'pageBlock', attrs: { pageId: 'keep-subpage' } }
      ]
    });

    await editNotebookMarkdownAiHandler.run(
      {
        type: 'edit_notebook_markdown',
        tabId,
        edits: [
          { section: 'Plan', mode: 'append', markdown: 'Added step' },
          { find: 'TODO', replace: 'DONE' }
        ]
      },
      { connId: '', db: '' }
    );

    const doc = useNotebookStore.getState().getDocument(tabId)!.doc;
    expect(
      doc.content.some(n => n.type === 'pageBlock' && n.attrs?.pageId === 'keep-subpage')
    ).toBe(true);
    const md = serializeNotebookMarkdown(doc);
    expect(md).toContain('DONE item');
    expect(md).toContain('Added step');
  });

  it('creates cloud subpages, inserts pageBlock into parent, and supports open: true', async () => {
    let seq = 1;
    createDocApiMock.mockImplementation(async (name: string, type: string, content: string) => ({
      id: `doc-${seq++}`,
      userId: 'u1',
      name,
      type,
      content,
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z'
    }));
    updateDocApiMock.mockImplementation(async (id: string, name?: string, content = '') => ({
      id,
      userId: 'u1',
      name: name ?? 'Parent Note',
      type: 'notebook',
      content,
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:01:00.000Z'
    }));

    const parentTabId = openHostExtensionTab('notebook', {}, { title: 'Parent Note' });
    openedTabIds.push(parentTabId);
    useNotebookStore.getState().createNotebook(parentTabId, 'Parent Note');
    useNotebookStore
      .getState()
      .setNotebookDoc(parentTabId, parseNotebookMarkdown('# Overview\n\nMain body'));

    const res1 = await createNotebookSubpageAiHandler.run(
      {
        type: 'create_notebook_subpage',
        parentTabId,
        title: 'Latency Breakdown',
        markdown: '## P99\n\n42ms',
        open: false
      },
      { connId: '', db: '' }
    );
    expect(res1).toEqual({ tabId: parentTabId });
    expect(getKnownPageTitle('doc-2')).toBe('Latency Breakdown');
    const parentDocAfterFirst = useNotebookStore.getState().getDocument(parentTabId)!.doc;
    expect(
      parentDocAfterFirst.content.some(n => n.type === 'pageBlock' && n.attrs?.pageId === 'doc-2')
    ).toBe(true);

    const res2 = await createNotebookSubpageAiHandler.run(
      {
        type: 'create_notebook_subpage',
        parentTabId,
        title: 'Opened Subpage',
        open: true
      },
      { connId: '', db: '' }
    );
    const childTabId = (res2 as { tabId: string }).tabId;
    openedTabIds.push(childTabId);
    expect(childTabId).not.toBe(parentTabId);
    expect(getHostDocumentTab(childTabId)?.cloudDocumentId).toBe('doc-3');

    const fileTabId = openHostExtensionTab(
      'notebook',
      { filePath: '/tmp/local.dnb' },
      { title: 'local.dnb', filePath: '/tmp/local.dnb' }
    );
    openedTabIds.push(fileTabId);
    useNotebookStore.getState().createNotebook(fileTabId, 'local');
    await expect(
      createNotebookSubpageAiHandler.run(
        { type: 'create_notebook_subpage', parentTabId: fileTabId, title: 'Nope' },
        { connId: '', db: '' }
      )
    ).rejects.toThrow(/cloud notebooks/i);
  });

  it('inserts pageLink to an existing cloud notebook and rejects self-links or missing targets', async () => {
    const targetNb = createEmptyNotebookV2('Runbook', '2026-12-08T00:00:00.000Z');
    useCloudStore.setState({
      documents: [
        {
          id: 'doc-parent',
          userId: 'u1',
          name: 'Incident',
          type: 'notebook',
          content: serializeNotebookV2(
            createEmptyNotebookV2('Incident', '2026-12-08T00:00:00.000Z')
          ),
          createdAt: '2026-12-08T00:00:00.000Z',
          updatedAt: '2026-12-08T00:00:00.000Z'
        },
        {
          id: 'doc-runbook',
          userId: 'u1',
          name: 'Runbook',
          type: 'notebook',
          content: serializeNotebookV2(targetNb),
          createdAt: '2026-12-08T00:00:00.000Z',
          updatedAt: '2026-12-08T00:00:00.000Z'
        }
      ]
    });

    const parentTabId = openHostCloudDocumentTab(
      'doc-parent',
      'Incident',
      'notebook',
      useCloudStore.getState().documents[0].content!
    );
    openedTabIds.push(parentTabId);
    useNotebookStore.getState().createNotebook(parentTabId, 'Incident');
    useNotebookStore
      .getState()
      .setNotebookDoc(parentTabId, parseNotebookMarkdown('## References\n\nSee also:\n\n## End'));

    await insertNotebookPageLinkAiHandler.run(
      {
        type: 'insert_notebook_page_link',
        tabId: parentTabId,
        targetPageId: 'doc-runbook',
        section: 'References'
      },
      { connId: '', db: '' }
    );

    expect(getKnownPageTitle('doc-runbook')).toBe('Runbook');
    const content = useNotebookStore.getState().getDocument(parentTabId)!.doc.content;
    const endIdx = content.findIndex(n => n.type === 'heading' && n.content?.[0]?.text === 'End');
    expect(content[endIdx - 1]).toEqual({
      type: 'paragraph',
      content: [{ type: 'pageLink', attrs: { pageId: 'doc-runbook' } }]
    });

    await expect(
      insertNotebookPageLinkAiHandler.run(
        { type: 'insert_notebook_page_link', tabId: parentTabId, targetPageId: 'doc-parent' },
        { connId: '', db: '' }
      )
    ).rejects.toThrow(/itself/i);

    await expect(
      insertNotebookPageLinkAiHandler.run(
        { type: 'insert_notebook_page_link', tabId: parentTabId, targetPageId: 'doc-missing' },
        { connId: '', db: '' }
      )
    ).rejects.toThrow(/not found/i);
  });

  it('reads AI content from live store or unhydrated cloud document and returns undefined on loadError', async () => {
    const cloudNb = createEmptyNotebookV2('Cloud Note', '2026-12-08T00:00:00.000Z');
    cloudNb.doc = parseNotebookMarkdown('# From Cloud\n\nBody text');
    const serialized = serializeNotebookV2(cloudNb);
    useCloudStore.setState({
      documents: [
        {
          id: 'cloud-1',
          userId: 'u1',
          name: 'Cloud Note',
          type: 'notebook',
          content: serialized,
          createdAt: '2026-12-08T00:00:00.000Z',
          updatedAt: '2026-12-08T00:00:00.000Z'
        }
      ]
    });

    const cloudTabId = openHostCloudDocumentTab('cloud-1', 'Cloud Note', 'notebook', serialized);
    openedTabIds.push(cloudTabId);
    // Not in useNotebookStore yet -> falls back to validated cloud JSON.
    expect(await readNotebookAiContent(cloudTabId)).toContain('# From Cloud');

    // Load into store and check store takes precedence.
    useNotebookStore.getState().createNotebook(cloudTabId, 'Cloud Note');
    useNotebookStore
      .getState()
      .setNotebookDoc(cloudTabId, parseNotebookMarkdown('# Live Store Edit'));
    expect(await readNotebookAiContent(cloudTabId)).toContain('# Live Store Edit');

    // Load error fails closed.
    useNotebookStore.getState().setLoadError(cloudTabId, 'Corrupt notebook JSON');
    expect(await readNotebookAiContent(cloudTabId)).toBeUndefined();
  });
});
