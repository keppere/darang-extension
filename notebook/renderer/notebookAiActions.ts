import type {
  AiActionHandler,
  ExtensionAiOutcome,
  ExtensionAiRunContext
} from '@host/renderer/aiActions';
import type { HostDocumentTab } from '@host/renderer/cloudDocuments';
import {
  createCloudDocumentInStore,
  getActiveHostTabId,
  getCloudSyncState,
  getHostCloudDocuments,
  getHostTabs,
  openHostCloudDocumentTab,
  openHostExtensionTab,
  renameHostTab
} from '@host/renderer/cloudDocuments';
import type { NotebookAction } from '@ext/notebook/shared/ai';
import {
  createEmptyNotebookV2,
  createEmptyProseMirrorDoc,
  serializeNotebookV2
} from '@ext/notebook/shared/notebookDocument';
import type { NotebookDocumentV2, ProseMirrorNode } from '@ext/notebook/shared/notebookTypes';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { appendBlockNodeToDoc, applyNotebookEdits } from '@ext/notebook/renderer/notebookAiOps';
import { scheduleNotebookAutosave } from '@ext/notebook/renderer/notebookAutosave';
import { ensureParentTabSaved } from '@ext/notebook/renderer/notebookPageActions';
import { recordKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import { parseNotebookMarkdown } from '@ext/notebook/renderer/notebookSchema';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import {
  isNotebookHostTab,
  notebookTabDocId,
  notebookTabFilePath
} from '@ext/notebook/renderer/notebookTabRef';

function resolveExistingNotebookTab(
  requestedTabId: string | undefined,
  ctx: ExtensionAiRunContext
): HostDocumentTab {
  const candidateId =
    requestedTabId?.trim() || ctx.activeTab?.id || getActiveHostTabId() || undefined;
  if (!candidateId) {
    throw new Error('No active notebook tab found');
  }
  const tab = getHostTabs().find(t => t.id === candidateId);
  if (!tab || !isNotebookHostTab(tab)) {
    throw new Error(`Tab "${candidateId}" is not a notebook tab`);
  }
  return tab;
}

function ensureNotebookLoaded(tab: HostDocumentTab): NotebookDocumentV2 {
  const store = useNotebookStore.getState();
  const loadError = store.loadErrors[tab.id];
  if (loadError) {
    throw new Error(`Notebook could not be loaded: ${loadError}`);
  }

  const existing = store.notebooks[tab.id];
  if (existing) {
    return existing;
  }

  const docId = notebookTabDocId(tab);
  if (docId) {
    const cloudDoc = getHostCloudDocuments().find(d => d.id === docId);
    if (cloudDoc && typeof cloudDoc.content === 'string') {
      const validation = validateNotebookJson(cloudDoc.content, 'cloud', {
        documentName: cloudDoc.name,
        fallbackTitle: tab.title
      });
      if (!validation.ok) {
        throw new Error(validation.error);
      }
      store.loadNotebook(tab.id, validation.doc);
      const loaded = useNotebookStore.getState().notebooks[tab.id];
      if (loaded) return loaded;
    }
  }

  throw new Error('Notebook content is not loaded yet');
}

export async function runNotebookAiAction(
  action: NotebookAction,
  ctx: ExtensionAiRunContext
): Promise<ExtensionAiOutcome> {
  const notebookStore = useNotebookStore.getState();

  if (action.type === 'create_notebook') {
    const title = action.title.trim() || 'AI Notebook';
    const tabId = openHostExtensionTab('notebook', {}, { title });
    notebookStore.createNotebook(tabId, title);
    if (action.markdown && action.markdown.trim().length > 0) {
      notebookStore.setNotebookDoc(tabId, parseNotebookMarkdown(action.markdown));
    }
    scheduleNotebookAutosave(tabId);
    return { tabId };
  }

  if (action.type === 'append_notebook_markdown') {
    let targetTab: HostDocumentTab | undefined;
    if (action.tabId && action.tabId.trim().length > 0) {
      targetTab = resolveExistingNotebookTab(action.tabId, ctx);
    } else {
      const candidateId = ctx.activeTab?.id || getActiveHostTabId() || undefined;
      const found = candidateId ? getHostTabs().find(t => t.id === candidateId) : undefined;
      if (found && isNotebookHostTab(found)) {
        targetTab = found;
      }
    }

    let targetTabId: string;
    if (!targetTab) {
      targetTabId = openHostExtensionTab('notebook', {}, { title: 'AI Notebook' });
      notebookStore.createNotebook(targetTabId, 'AI Notebook');
    } else {
      targetTabId = targetTab.id;
      const loadError = notebookStore.loadErrors[targetTabId];
      if (loadError) {
        throw new Error(`Notebook could not be loaded: ${loadError}`);
      }
      if (!notebookStore.notebooks[targetTabId] && notebookTabDocId(targetTab)) {
        ensureNotebookLoaded(targetTab);
      }
    }

    if (action.markdown && action.markdown.trim().length > 0) {
      notebookStore.appendDoc(targetTabId, parseNotebookMarkdown(action.markdown));
    }
    scheduleNotebookAutosave(targetTabId);
    return { tabId: targetTabId };
  }

  if (action.type === 'replace_notebook_markdown') {
    const tab = resolveExistingNotebookTab(action.tabId, ctx);
    ensureNotebookLoaded(tab);
    const nextDoc =
      action.markdown.trim().length > 0
        ? parseNotebookMarkdown(action.markdown)
        : createEmptyProseMirrorDoc();
    notebookStore.setNotebookDoc(tab.id, nextDoc);

    const nextTitle = action.title?.trim();
    if (nextTitle) {
      notebookStore.syncNotebookTitle(tab.id, nextTitle);
      renameHostTab(tab.id, nextTitle);
    }
    scheduleNotebookAutosave(tab.id);
    return { tabId: tab.id };
  }

  if (action.type === 'edit_notebook_markdown') {
    const tab = resolveExistingNotebookTab(action.tabId, ctx);
    const current = ensureNotebookLoaded(tab);
    const nextDoc = applyNotebookEdits(current.doc, action.edits);
    notebookStore.setNotebookDoc(tab.id, nextDoc);
    scheduleNotebookAutosave(tab.id);
    return { tabId: tab.id };
  }

  if (action.type === 'clear_notebook') {
    const tab = resolveExistingNotebookTab(action.tabId, ctx);
    ensureNotebookLoaded(tab);
    notebookStore.setNotebookDoc(tab.id, createEmptyProseMirrorDoc());
    scheduleNotebookAutosave(tab.id);
    return { tabId: tab.id };
  }

  if (action.type === 'create_notebook_subpage') {
    const parentTab = resolveExistingNotebookTab(action.parentTabId, ctx);
    if (notebookTabFilePath(parentTab)) {
      throw new Error('Subpages are only supported for cloud notebooks, not local .dnb files');
    }
    ensureNotebookLoaded(parentTab);

    const parentDocId = await ensureParentTabSaved(parentTab.id);
    if (!parentDocId) {
      throw new Error('Could not save parent notebook before creating a subpage');
    }

    const title = action.title.trim() || 'Untitled Subpage';
    const childNb = createEmptyNotebookV2(title);
    if (action.markdown && action.markdown.trim().length > 0) {
      childNb.doc = parseNotebookMarkdown(action.markdown);
    }
    const childContent = serializeNotebookV2(childNb);

    const created = await createCloudDocumentInStore(title, 'notebook', childContent);
    if (!created) {
      throw new Error(getCloudSyncState().error || 'Could not create subpage');
    }

    recordKnownPageTitle(created.id, title);
    const latestParent = useNotebookStore.getState().notebooks[parentTab.id];
    if (latestParent) {
      const pageBlock: ProseMirrorNode = {
        type: 'pageBlock',
        attrs: { pageId: created.id }
      };
      useNotebookStore
        .getState()
        .setNotebookDoc(parentTab.id, appendBlockNodeToDoc(latestParent.doc, pageBlock));
      scheduleNotebookAutosave(parentTab.id);
    }

    if (action.open) {
      const childTabId = openHostCloudDocumentTab(created.id, title, 'notebook', childContent);
      useNotebookStore.getState().loadNotebook(childTabId, childNb);
      return { tabId: childTabId };
    }
    return { tabId: parentTab.id };
  }

  if (action.type === 'insert_notebook_page_link') {
    const tab = resolveExistingNotebookTab(action.tabId, ctx);
    if (notebookTabFilePath(tab)) {
      throw new Error('Page links are only supported for cloud notebooks, not local .dnb files');
    }
    const current = ensureNotebookLoaded(tab);
    const targetPageId = action.targetPageId.trim();
    if (!targetPageId) {
      throw new Error('Target page ID is required');
    }
    const selfDocId = notebookTabDocId(tab);
    if (selfDocId && selfDocId === targetPageId) {
      throw new Error('Cannot link a notebook to itself');
    }

    const targetDoc = getHostCloudDocuments().find(
      d => d.id === targetPageId && d.type === 'notebook'
    );
    if (!targetDoc) {
      throw new Error(`Cloud notebook "${targetPageId}" not found`);
    }

    recordKnownPageTitle(targetDoc.id, targetDoc.name);
    const linkParagraph: ProseMirrorNode = {
      type: 'paragraph',
      content: [{ type: 'pageLink', attrs: { pageId: targetDoc.id } }]
    };
    const nextDoc = appendBlockNodeToDoc(current.doc, linkParagraph, action.section);
    useNotebookStore.getState().setNotebookDoc(tab.id, nextDoc);
    scheduleNotebookAutosave(tab.id);
    return { tabId: tab.id };
  }

  return action satisfies never;
}

export const createNotebookAiHandler: AiActionHandler<'create_notebook'> = {
  describe: action => (action.title ? `Create Notebook: ${action.title}` : 'Create Notebook'),
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const appendNotebookMarkdownAiHandler: AiActionHandler<'append_notebook_markdown'> = {
  describe: () => 'Append Markdown',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const replaceNotebookMarkdownAiHandler: AiActionHandler<'replace_notebook_markdown'> = {
  describe: action =>
    action.title ? `Replace Notebook: ${action.title}` : 'Replace Notebook Markdown',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const editNotebookMarkdownAiHandler: AiActionHandler<'edit_notebook_markdown'> = {
  describe: action => `Edit Notebook (${action.edits.length} edits)`,
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const clearNotebookAiHandler: AiActionHandler<'clear_notebook'> = {
  describe: () => 'Clear Notebook',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const createNotebookSubpageAiHandler: AiActionHandler<'create_notebook_subpage'> = {
  describe: action => (action.title ? `Create Subpage: ${action.title}` : 'Create Subpage'),
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};

export const insertNotebookPageLinkAiHandler: AiActionHandler<'insert_notebook_page_link'> = {
  describe: () => 'Insert Notebook Page Link',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runNotebookAiAction(action, ctx)
};
