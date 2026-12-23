// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import {
  createNotebookEditorExtensions,
  type OpenPageOptions
} from '@ext/notebook/renderer/notebookEditorExtensions';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { clearKnownPageTitleCache } from '@ext/notebook/renderer/notebookPageTitleCache';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});

function TestEditorHarness({
  nodeType = 'pageBlock',
  initialPageId = 'child-1',
  initialTitle = 'Fallback Title',
  onOpenChildPage,
  onOpenPageLink,
  resolveChildPageMeta
}: {
  nodeType?: 'pageBlock' | 'pageLink';
  initialPageId?: string;
  initialTitle?: string;
  onOpenChildPage?: (pageId: string, options?: OpenPageOptions) => void;
  onOpenPageLink?: (pageId: string, options?: OpenPageOptions) => void;
  resolveChildPageMeta?: (pageId: string) => { title?: string; missing?: boolean } | undefined;
}) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: createNotebookEditorExtensions({
      onOpenChildPage,
      onOpenPageLink,
      resolveChildPageMeta
    }),
    content: {
      type: 'doc',
      content: [
        { type: nodeType, attrs: { pageId: initialPageId, title: initialTitle } },
        { type: 'paragraph', content: [{ type: 'text', text: 'after' }] }
      ]
    }
  });
  return <EditorContent editor={editor} />;
}

describe('PageBlockView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearKnownPageTitleCache();
    useCloudStore.setState({ documents: [], hasLoaded: true, error: null });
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
    cleanup();
  });

  it('displays live title from open child tab without modifying parent and opens on click', async () => {
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'child-1',
          userId: 'u1',
          name: 'Cloud Child Name',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const onOpen = vi.fn();
    render(<TestEditorHarness onOpenChildPage={onOpen} />);

    const linkBtn = await screen.findByTestId('notebook-page-block-link');
    expect(linkBtn.textContent).toContain('Cloud Child Name');

    // Open child tab and rename live in notebook store: parent block updates without touching parent JSON.
    act(() => {
      const childTabId = useTabsStore
        .getState()
        .openCloudDocumentTab('child-1', 'Cloud Child Name', 'notebook', '{}');
      useNotebookStore
        .getState()
        .loadNotebook(childTabId, createEmptyNotebookV2('Cloud Child Name'));
      useNotebookStore.getState().setNotebookTitle(childTabId, 'Live Renamed Child');
    });

    expect(linkBtn.textContent).toContain('Live Renamed Child');

    fireEvent.pointerDown(linkBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(linkBtn, { clientX: 10, clientY: 10 });
    expect(onOpen).toHaveBeenCalledWith('child-1');
  });

  it('Alt+click selects the pageBlock without opening it', async () => {
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'child-1',
          userId: 'u1',
          name: 'Target',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const onOpen = vi.fn();
    render(<TestEditorHarness onOpenChildPage={onOpen} />);

    const linkBtn = await screen.findByTestId('notebook-page-block-link');
    fireEvent.pointerDown(linkBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(linkBtn, { clientX: 10, clientY: 10, altKey: true });

    expect(onOpen).not.toHaveBeenCalled();
    const block = screen.getByTestId('notebook-page-block');
    expect(block.getAttribute('data-selected')).toBe('true');
  });

  it('renders "Page not found" with Remove button when target is missing and removes only the block', async () => {
    useCloudStore.setState({ hasLoaded: true, documents: [] });
    const onOpen = vi.fn();
    render(<TestEditorHarness onOpenChildPage={onOpen} />);

    expect(await screen.findByTestId('page-block-missing')).toBeDefined();
    expect(screen.getByText('Page not found')).toBeDefined();

    const linkBtn = screen.getByTestId('notebook-page-block-link');
    fireEvent.pointerDown(linkBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(linkBtn, { clientX: 10, clientY: 10 });
    expect(onOpen).not.toHaveBeenCalled();

    const removeBtn = screen.getByTestId('page-block-remove');
    fireEvent.click(removeBtn);
    expect(screen.queryByTestId('notebook-page-block')).toBeNull();
  });

  it('renders "Page not found" when the child tab is still open in a deleted loadError state', async () => {
    const childTabId = useTabsStore
      .getState()
      .openCloudDocumentTab('child-1', 'Deleted Child', 'notebook', '{}');
    useNotebookStore
      .getState()
      .setLoadError(
        childTabId,
        'This notebook was not found in your workspace. It may have been deleted on another device.'
      );
    useCloudStore.setState({ hasLoaded: true, documents: [] });

    const onOpen = vi.fn();
    render(<TestEditorHarness onOpenChildPage={onOpen} />);

    expect(await screen.findByTestId('page-block-missing')).toBeDefined();
    expect(screen.getByText('Page not found')).toBeDefined();
    expect(screen.getByTestId('page-block-remove')).toBeDefined();

    const linkBtn = screen.getByTestId('notebook-page-block-link');
    fireEvent.pointerDown(linkBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(linkBtn, { clientX: 10, clientY: 10 });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens child page when Enter is pressed on NodeSelection of pageBlock', () => {
    const onOpen = vi.fn();
    const editor = new Editor({
      extensions: createNotebookEditorExtensions({ onOpenChildPage: onOpen }),
      content: {
        type: 'doc',
        content: [
          { type: 'pageBlock', attrs: { pageId: 'child-enter', title: 'Enter Target' } },
          { type: 'paragraph' }
        ]
      }
    });

    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(event);
    expect(onOpen).toHaveBeenCalledWith('child-enter');
    editor.destroy();
  });

  it('Backspace at offset 0 of paragraph after pageBlock selects pageBlock first', () => {
    const editor = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'pageBlock', attrs: { pageId: 'child-bs', title: 'BS Target' } },
          { type: 'paragraph' }
        ]
      }
    });

    editor.commands.setTextSelection(2);
    expect(editor.state.selection.from).toBe(2);
    const ev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(ev);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    editor.destroy();
  });

  it('shows last known child title in "Page not found" after close & delete without dirtying parent, and falls back to attrs.title on an unseen device (UAT-03)', async () => {
    const parentTabId = useTabsStore
      .getState()
      .openCloudDocumentTab('parent-1', 'Parent Note', 'notebook', '{}');
    const parentDoc = createEmptyNotebookV2('Parent Note');
    parentDoc.doc.content = [
      { type: 'pageBlock', attrs: { pageId: 'child-uat03', title: 'Untitled' } },
      { type: 'paragraph', content: [{ type: 'text', text: 'body' }] }
    ];
    useNotebookStore.getState().loadNotebook(parentTabId, parentDoc);

    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'child-uat03',
          userId: 'u1',
          name: 'Untitled',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const { unmount } = render(
      <TestEditorHarness initialPageId="child-uat03" initialTitle="Untitled" />
    );

    const linkBtn = await screen.findByTestId('notebook-page-block-link');
    expect(linkBtn.textContent).toContain('Untitled');

    // Open child tab, rename to "Sibling A", close child tab, and delete child from cloud store.
    act(() => {
      const childTabId = useTabsStore
        .getState()
        .openCloudDocumentTab('child-uat03', 'Untitled', 'notebook', '{}');
      useNotebookStore.getState().loadNotebook(childTabId, createEmptyNotebookV2('Untitled'));
      useNotebookStore.getState().setNotebookTitle(childTabId, 'Sibling A');
      useCloudStore.setState({
        documents: [
          {
            id: 'child-uat03',
            userId: 'u1',
            name: 'Sibling A',
            type: 'notebook',
            content: '{}',
            createdAt: '',
            updatedAt: ''
          }
        ]
      });
    });

    expect(linkBtn.textContent).toContain('Sibling A');
    expect(useNotebookStore.getState().isDirty(parentTabId)).toBe(false);
    expect(useNotebookStore.getState().notebooks[parentTabId]?.doc.content[0]?.attrs?.title).toBe(
      'Untitled'
    );

    await act(async () => {
      const childTabId = useTabsStore
        .getState()
        .tabs.find(t => t.cloudDocumentId === 'child-uat03')!.id;
      useNotebookStore.getState().markSaved(childTabId);
      useNotebookStore.getState().removeNotebook(childTabId);
      useTabsStore.setState(s => ({ tabs: s.tabs.filter(t => t.id !== childTabId) }));
      useCloudStore.setState({ documents: [] });
    });

    expect(await screen.findByTestId('page-block-missing')).toBeDefined();
    expect(screen.getByTestId('notebook-page-block-link').textContent).toContain('Sibling A');
    expect(screen.getByText('Page not found')).toBeDefined();
    expect(useNotebookStore.getState().isDirty(parentTabId)).toBe(false);

    // Unseen device (no per-device cache) falls back to the stored pageBlock attrs.title ("Untitled").
    unmount();
    clearKnownPageTitleCache();
    render(<TestEditorHarness initialPageId="child-uat03" initialTitle="Untitled" />);
    expect(await screen.findByTestId('page-block-missing')).toBeDefined();
    expect(screen.getByTestId('notebook-page-block-link').textContent).toContain('Untitled');
  });

  it('renders pageLink distinctly, opens via onOpenPageLink on click/Enter, Alt+click selects, and handles missing + Remove', async () => {
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'target-link-1',
          userId: 'u1',
          name: 'Linked Target',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const onOpenChild = vi.fn();
    const onOpenLink = vi.fn();
    const { unmount } = render(
      <TestEditorHarness
        nodeType="pageLink"
        initialPageId="target-link-1"
        initialTitle="Old Cached Name"
        onOpenChildPage={onOpenChild}
        onOpenPageLink={onOpenLink}
      />
    );

    const wrapper = await screen.findByTestId('notebook-page-link');
    expect(wrapper.getAttribute('data-type')).toBe('page-link');
    expect(wrapper.className).toContain('is-page-link');

    const linkBtn = screen.getByTestId('notebook-page-link-open');
    expect(linkBtn.textContent).toContain('Linked Target');

    fireEvent.pointerDown(linkBtn, { clientX: 5, clientY: 5 });
    fireEvent.click(linkBtn, { clientX: 5, clientY: 5, altKey: true });
    expect(wrapper.getAttribute('data-selected')).toBe('true');
    expect(onOpenLink).not.toHaveBeenCalled();

    fireEvent.pointerDown(linkBtn, { clientX: 5, clientY: 5 });
    fireEvent.click(linkBtn, { clientX: 5, clientY: 5 });
    expect(onOpenLink).toHaveBeenCalledWith('target-link-1');
    expect(onOpenChild).not.toHaveBeenCalled();

    unmount();
    useCloudStore.setState({ hasLoaded: true, documents: [] });
    render(
      <TestEditorHarness
        nodeType="pageLink"
        initialPageId="target-link-missing"
        initialTitle="Gone Page"
        onOpenPageLink={onOpenLink}
      />
    );
    expect(await screen.findByTestId('page-link-missing')).toBeDefined();
    expect(screen.getByText('Page not found')).toBeDefined();
    fireEvent.click(screen.getByTestId('page-link-remove'));
    expect(screen.queryByTestId('notebook-page-link')).toBeNull();
  });

  it('uses visible link border tokens in both themes and forces muted title colour on missing blocks even with blockTextColor (LUAT-1 & LUAT-3)', () => {
    const tokensCss = readFileSync(resolve(__dirname, '../../../src/styles/tokens.css'), 'utf8');
    const pagesCss = readFileSync(resolve(__dirname, './notebookPages.css'), 'utf8');

    // Both dark and light theme blocks in tokens.css define --color-note-link-border.
    expect(tokensCss.match(/--color-note-link-border:/g)).toHaveLength(2);
    expect(pagesCss).toMatch(
      /\.notebook-page-block\.is-page-link\s*\{[^}]*--color-note-link-border/
    );

    // Missing title rule overrides [data-note-block-color='...'] specificity (.notebook-tiptap .ProseMirror [data-note-block-color]).
    expect(pagesCss).toMatch(
      /\.notebook-tiptap\s+\.ProseMirror\s+\.notebook-page-block\.is-missing\s+\.notebook-page-block-title[^{]*\{[^}]*color:\s*var\(--color-text-muted\)/
    );
  });

  it('passes { newTab: true } on Ctrl+click, Meta+click, and Mod-Enter for pageBlock and pageLink', async () => {
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'child-mod',
          userId: 'u1',
          name: 'Mod Child',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        },
        {
          id: 'link-mod',
          userId: 'u1',
          name: 'Mod Link',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const onOpenChild = vi.fn();
    const onOpenLink = vi.fn();
    const { unmount } = render(
      <TestEditorHarness
        nodeType="pageBlock"
        initialPageId="child-mod"
        onOpenChildPage={onOpenChild}
        onOpenPageLink={onOpenLink}
      />
    );

    const blockBtn = await screen.findByTestId('notebook-page-block-link');
    fireEvent.pointerDown(blockBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(blockBtn, { clientX: 10, clientY: 10, ctrlKey: true });
    expect(onOpenChild).toHaveBeenLastCalledWith('child-mod', { newTab: true });

    fireEvent.pointerDown(blockBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(blockBtn, { clientX: 10, clientY: 10, metaKey: true });
    expect(onOpenChild).toHaveBeenLastCalledWith('child-mod', { newTab: true });

    unmount();
    render(
      <TestEditorHarness
        nodeType="pageLink"
        initialPageId="link-mod"
        onOpenChildPage={onOpenChild}
        onOpenPageLink={onOpenLink}
      />
    );

    const linkBtn = await screen.findByTestId('notebook-page-link-open');
    fireEvent.pointerDown(linkBtn, { clientX: 10, clientY: 10 });
    fireEvent.click(linkBtn, { clientX: 10, clientY: 10, ctrlKey: true });
    expect(onOpenLink).toHaveBeenLastCalledWith('link-mod', { newTab: true });

    const editor = new Editor({
      extensions: createNotebookEditorExtensions({
        onOpenChildPage: onOpenChild,
        onOpenPageLink: onOpenLink
      }),
      content: {
        type: 'doc',
        content: [
          { type: 'pageBlock', attrs: { pageId: 'child-enter-new', title: 'Child' } },
          { type: 'pageLink', attrs: { pageId: 'link-enter-new', title: 'Link' } }
        ]
      }
    });

    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(onOpenChild).toHaveBeenLastCalledWith('child-enter-new', { newTab: true });

    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)));
    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(onOpenLink).toHaveBeenLastCalledWith('link-enter-new', { newTab: true });
    editor.destroy();
  });
});
