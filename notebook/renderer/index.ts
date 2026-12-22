import { createElement, lazy } from 'react';
import { NotebookIcon } from '@ext/notebook/renderer/NotebookIcon';
import { defineRendererExtension } from '@host/renderer/define';
import type { AppEffectProps } from '@host/renderer/appEffects';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  recordKnownPageTitle,
  recordKnownPageTitles
} from '@ext/notebook/renderer/notebookPageTitleCache';
import { manifest } from '../manifest';
import { notebookShared } from '../shared';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/renderer/log';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    notebook: { docId?: string; filePath?: string };
  }
}

const NotebookExtensionTab = lazy(() =>
  import('@ext/notebook/renderer/NotebookEditor').then(m => {
    const Inner = m.NotebookEditor;
    function NotebookTabWrapper({ tabId }: TabViewProps<'notebook'>) {
      return createElement(Inner, { tabId });
    }
    return { default: NotebookTabWrapper };
  })
);

const NotebookInitializerEffect = lazy(() =>
  import('@ext/notebook/renderer/useNotebookInitializer').then(m => {
    function NotebookInit({ authInitialized }: AppEffectProps) {
      m.useNotebookInitializer(authInitialized);
      return null;
    }
    return { default: NotebookInit };
  })
);

function fileBaseTitle(filePath: string): string {
  const segment = filePath.split(/[\\/]/).pop() ?? '';
  const trimmed = segment.replace(/\.dnb$/i, '').trim();
  return trimmed || 'Untitled Notebook';
}

/** Load a notebook opened from the cloud into its tab, or show why it can't be loaded. */
function openCloudNotebook(tabId: string, title: string, content: string | null | undefined): void {
  if (content === null || content === undefined) {
    useNotebookStore
      .getState()
      .setLoadError(tabId, 'The cloud copy of this notebook has no content.');
    return;
  }
  void Promise.all([
    import('@host/renderer/cloudDocuments'),
    import('@ext/notebook/renderer/notebookSerialization')
  ])
    .then(([{ getHostDocumentTab }, { validateNotebookJson }]) => {
      if (!getHostDocumentTab(tabId)) return;
      const nbState = useNotebookStore.getState();
      if (nbState.notebooks[tabId] || nbState.loadErrors[tabId]) return;
      const validation = validateNotebookJson(content || '{"cells":[]}', 'cloud', {
        documentName: title
      });
      if (validation.ok) {
        nbState.loadNotebook(tabId, validation.doc);
      } else {
        rootLog
          .child('notebook-extension')
          .error('Failed to open cloud notebook', validation.error, { tabId });
        nbState.setLoadError(tabId, validation.error);
      }
    })
    .catch(err => {
      rootLog
        .child('notebook-extension')
        .error('Failed to validate cloud notebook', err, { tabId });
      const nbState = useNotebookStore.getState();
      if (!nbState.notebooks[tabId]) nbState.setLoadError(tabId, errorMessage(err));
    });
}

function registerNotebookAiActions(ctx: RendererContext): void {
  ctx.aiActions.register('create_notebook', {
    describe: action => (action.title ? `Create Notebook: ${action.title}` : 'Create Notebook'),
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { createNotebookAiHandler } = await import('@ext/notebook/renderer/notebookAiActions');
      return createNotebookAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('append_notebook_markdown', {
    describe: () => 'Append Markdown',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { appendNotebookMarkdownAiHandler } =
        await import('@ext/notebook/renderer/notebookAiActions');
      return appendNotebookMarkdownAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('replace_notebook_markdown', {
    describe: action =>
      action.title ? `Replace Notebook: ${action.title}` : 'Replace Notebook Markdown',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { replaceNotebookMarkdownAiHandler } =
        await import('@ext/notebook/renderer/notebookAiActions');
      return replaceNotebookMarkdownAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('edit_notebook_markdown', {
    describe: action => `Edit Notebook (${action.edits.length} edits)`,
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { editNotebookMarkdownAiHandler } =
        await import('@ext/notebook/renderer/notebookAiActions');
      return editNotebookMarkdownAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('clear_notebook', {
    describe: () => 'Clear Notebook',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { clearNotebookAiHandler } = await import('@ext/notebook/renderer/notebookAiActions');
      return clearNotebookAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('create_notebook_subpage', {
    describe: action => (action.title ? `Create Subpage: ${action.title}` : 'Create Subpage'),
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { createNotebookSubpageAiHandler } =
        await import('@ext/notebook/renderer/notebookAiActions');
      return createNotebookSubpageAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('insert_notebook_page_link', {
    describe: () => 'Insert Notebook Page Link',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { insertNotebookPageLinkAiHandler } =
        await import('@ext/notebook/renderer/notebookAiActions');
      return insertNotebookPageLinkAiHandler.run(action, runCtx);
    }
  });
}

export const notebookRenderer = defineRendererExtension({
  kind: 'feature',
  manifest,
  shared: notebookShared,
  activate(ctx) {
    ctx.tabKinds.register({
      id: 'notebook',
      title: 'Untitled Notebook',
      component: NotebookExtensionTab,
      icon: () => createElement(NotebookIcon, { width: 14, height: 14, strokeWidth: 2 }),
      persisted: true,
      migrateV1(raw) {
        if (raw.isNotebookTab !== true) return undefined;
        const docId =
          typeof raw.cloudDocumentId === 'string' && raw.cloudDocumentId
            ? raw.cloudDocumentId
            : undefined;
        const filePath =
          typeof raw.filePath === 'string' && raw.filePath ? raw.filePath : undefined;
        return {
          ...(docId ? { docId } : {}),
          ...(filePath ? { filePath } : {})
        };
      }
    });

    ctx.documentKinds.register({
      id: 'notebook',
      tabKind: 'notebook',
      createTabPayload: docId => ({ docId }),
      docIdFromPayload: payload => payload.docId || undefined,
      filePathFromPayload: payload => payload.filePath || undefined,
      icon: props =>
        createElement(NotebookIcon, {
          className: props?.className,
          width: props?.width ?? 13,
          height: props?.height ?? 13,
          strokeWidth: 2
        }),
      autosaves: true,
      supportsManualSave: false,
      readForAi: true,
      async save(tabId) {
        const { flushNotebookAutosave } = await import('@ext/notebook/renderer/notebookAutosave');
        await flushNotebookAutosave(tabId);
      },
      async saveAs(tabId) {
        const nbState = useNotebookStore.getState();
        const doc = nbState.notebooks[tabId];
        if (!doc || nbState.loadErrors[tabId]) return;
        const [
          { getHostDocumentTab, setHostTabFilePath },
          { notebookFileApi },
          { notebookTabDocId }
        ] = await Promise.all([
          import('@host/renderer/cloudDocuments'),
          import('@ext/notebook/renderer/notebookFileApi'),
          import('@ext/notebook/renderer/notebookTabRef')
        ]);
        const tab = getHostDocumentTab(tabId);
        const defaultTitle = doc.title.trim() || tab?.title || 'Untitled Notebook';
        const savedPath = await notebookFileApi.saveAs(serializeNotebookV2(doc), defaultTitle);
        if (!savedPath) return;
        if (!notebookTabDocId(tab)) {
          setHostTabFilePath(tabId, savedPath);
          useNotebookStore.getState().markSaved(tabId);
        }
      },
      saveFailed: tabId => Boolean(useNotebookStore.getState().saveErrors[tabId]),
      // Only save errors matter to the host: the store also changes on every keystroke.
      subscribeSaveFailed: listener =>
        useNotebookStore.subscribe((state, prev) => {
          if (state.saveErrors !== prev.saveErrors) listener();
        }),
      async readAiContent(tabId) {
        const { readNotebookAiContent } = await import('@ext/notebook/renderer/notebookAiContext');
        return readNotebookAiContent(tabId);
      },
      onOpenedFromCloud: openCloudNotebook,
      async confirmAndDelete(docId, docName, options) {
        const { confirmAndDeleteNotebook } = await import('@ext/notebook/renderer/notebookDelete');
        return confirmAndDeleteNotebook(docId, docName, {
          fallbackTab: options?.fallbackTabId ? { id: options.fallbackTabId } : undefined
        });
      },
      async onDeleted(tabId) {
        const { cancelNotebookAutosave } = await import('@ext/notebook/renderer/notebookAutosave');
        cancelNotebookAutosave(tabId);
        useNotebookStore.getState().removeNotebook(tabId);
      },
      onCloudRenamed(docId, nextName, affectedTabIds) {
        recordKnownPageTitle(docId, nextName);
        const nbStore = useNotebookStore.getState();
        for (const tabId of affectedTabIds) {
          nbStore.syncNotebookTitle(tabId, nextName, { persisted: true });
        }
      },
      onLocalRenamed(tabId, nextName) {
        useNotebookStore.getState().syncNotebookTitle(tabId, nextName, { persisted: false });
      },
      onCloudDocumentsLoaded(docs) {
        recordKnownPageTitles(
          docs.filter(d => d.type === 'notebook').map(d => ({ pageId: d.id, title: d.name }))
        );
      },
      onCloudDocumentChanged(doc) {
        if (doc.type === 'notebook') {
          recordKnownPageTitle(doc.id, doc.name);
        }
      }
    });

    ctx.appEffects.register(NotebookInitializerEffect);
    registerNotebookAiActions(ctx);

    ctx.menuActions.register('new-notebook', async () => {
      const { openHostExtensionTab } = await import('@host/renderer/cloudDocuments');
      const tabId = openHostExtensionTab('notebook', {});
      useNotebookStore.getState().createNotebook(tabId, 'Untitled Notebook');
    });

    ctx.menuActions.register('open-notebook', async () => {
      const [
        { focusHostTab, getHostTabs, openHostExtensionTab },
        { notebookFileApi },
        { alertHostDialog },
        { notebookTabFilePath }
      ] = await Promise.all([
        import('@host/renderer/cloudDocuments'),
        import('@ext/notebook/renderer/notebookFileApi'),
        import('@host/renderer/uiState'),
        import('@ext/notebook/renderer/notebookTabRef')
      ]);
      const opened = await notebookFileApi.open();
      if (!opened) return;

      const existing = getHostTabs().find(
        t => t.extension?.kind === 'notebook' && notebookTabFilePath(t) === opened.filePath
      );
      if (existing) {
        focusHostTab(existing.id);
        return;
      }

      const { validateNotebookJson } = await import('@ext/notebook/renderer/notebookSerialization');
      const validation = validateNotebookJson(opened.content, 'file', {
        fallbackTitle: fileBaseTitle(opened.filePath)
      });
      if (!validation.ok) {
        await alertHostDialog({
          title: 'Open Failed',
          message: validation.error
        });
        return;
      }

      const tabId = openHostExtensionTab(
        'notebook',
        { filePath: opened.filePath },
        { title: validation.doc.title, filePath: opened.filePath }
      );
      useNotebookStore.getState().loadNotebook(tabId, validation.doc);
    });
  }
});
