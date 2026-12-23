import { createElement, lazy } from 'react';
import { WhiteboardIcon } from '@ext/whiteboard/renderer/WhiteboardIcon';
import { defineRendererExtension } from '@host/renderer/define';
import type { AppEffectProps } from '@host/renderer/appEffects';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { isWhiteboardCanvasFocused } from '@ext/whiteboard/renderer/tab/whiteboardEditorBridge';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import { manifest } from '../manifest';
import { whiteboardShared } from '../shared';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    whiteboard: { docId: string };
  }
}

const WhiteboardExtensionTab = lazy(() =>
  import('@ext/whiteboard/renderer/tab/WhiteboardTab').then(m => {
    const Inner = m.WhiteboardTab;
    function WhiteboardTabWrapper({ tabId, title, isActive, payload }: TabViewProps<'whiteboard'>) {
      return createElement(Inner, {
        tab: {
          id: tabId,
          title: title ?? 'Untitled Whiteboard',
          cloudDocumentId: payload.docId || undefined
        },
        isActive
      });
    }
    return { default: WhiteboardTabWrapper };
  })
);

const WhiteboardInitializerEffect = lazy(() =>
  import('@ext/whiteboard/renderer/useWhiteboardInitializer').then(m => {
    function WhiteboardInit({ authInitialized }: AppEffectProps) {
      m.useWhiteboardInitializer(authInitialized);
      return null;
    }
    return { default: WhiteboardInit };
  })
);

export const whiteboardRenderer = defineRendererExtension({
  kind: 'feature',
  manifest,
  shared: whiteboardShared,
  activate(ctx) {
    ctx.tabKinds.register({
      id: 'whiteboard',
      title: 'Untitled Whiteboard',
      component: WhiteboardExtensionTab,
      icon: () => createElement(WhiteboardIcon, { width: 14, height: 14, strokeWidth: 2 }),
      persisted: true,
      migrateV1(raw) {
        if (raw.isWhiteboardTab !== true) return undefined;
        const docId = raw.whiteboardDocId ?? raw.cloudDocumentId;
        return typeof docId === 'string' ? { docId } : undefined;
      }
    });

    ctx.documentKinds.register({
      id: 'whiteboard',
      tabKind: 'whiteboard',
      createTabPayload: docId => ({ docId }),
      docIdFromPayload: payload => payload.docId || undefined,
      icon: props =>
        createElement(WhiteboardIcon, {
          className: props?.className,
          width: props?.width ?? 13,
          height: props?.height ?? 13,
          strokeWidth: 2
        }),
      autosaves: true,
      supportsManualSave: false,
      readForAi: true,
      async readAiContent(tabId) {
        const { readWhiteboardAiContent } =
          await import('@ext/whiteboard/renderer/whiteboardAiContext');
        return readWhiteboardAiContent(tabId);
      },
      async save(tabId) {
        const { saveWhiteboardForUserAction } =
          await import('@ext/whiteboard/renderer/whiteboardAutosave');
        await saveWhiteboardForUserAction(tabId);
      },
      saveFailed: tabId => Boolean(useWhiteboardStore.getState().entries[tabId]?.saveError),
      subscribeSaveFailed: listener => useWhiteboardStore.subscribe(listener),
      async onDeleted(tabId) {
        const [{ cancelWhiteboardAutosave }, { releaseWhiteboardSession }] = await Promise.all([
          import('@ext/whiteboard/renderer/whiteboardAutosave'),
          import('@ext/whiteboard/renderer/tab/whiteboardSessionRegistry')
        ]);
        cancelWhiteboardAutosave(tabId);
        releaseWhiteboardSession(tabId, { clearViewportStorage: true });
      },
      async renameWithFlush(tabIds, applyRename) {
        const { runWithWhiteboardFlushBarriers } =
          await import('@ext/whiteboard/renderer/whiteboardAutosave');
        await runWithWhiteboardFlushBarriers(tabIds, async flushHeldTab => {
          for (const tabId of tabIds) {
            await flushHeldTab(tabId);
          }
          await applyRename();
        });
      },
      onMenuAction(action) {
        if (action === 'reset-zoom') {
          window.dispatchEvent(new CustomEvent('whiteboard:reset-zoom'));
        } else {
          window.dispatchEvent(new CustomEvent('whiteboard:edit-action', { detail: { action } }));
        }
      }
    });

    ctx.appEffects.register(WhiteboardInitializerEffect);
    ctx.keyOwnership.register(() => isWhiteboardCanvasFocused());
    registerWhiteboardAiActions(ctx);
  }
});

function registerWhiteboardAiActions(ctx: RendererContext): void {
  ctx.aiActions.register('create_whiteboard', {
    describe: action => (action.title ? `Create Whiteboard: ${action.title}` : 'Create Whiteboard'),
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { createWhiteboardAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return createWhiteboardAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('add_whiteboard_elements', {
    describe: action =>
      `Add ${action.elements.length} Whiteboard Element${action.elements.length === 1 ? '' : 's'}`,
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { addWhiteboardElementsAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return addWhiteboardElementsAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('update_whiteboard_elements', {
    describe: action =>
      `Update ${action.updates.length} Whiteboard Element${action.updates.length === 1 ? '' : 's'}`,
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { updateWhiteboardElementsAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return updateWhiteboardElementsAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('delete_whiteboard_elements', {
    describe: action =>
      `Delete ${action.elementIds.length} Whiteboard Element${action.elementIds.length === 1 ? '' : 's'}`,
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { deleteWhiteboardElementsAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return deleteWhiteboardElementsAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('group_whiteboard_elements', {
    describe: action =>
      action.action === 'ungroup' ? 'Ungroup Whiteboard Elements' : 'Group Whiteboard Elements',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { groupWhiteboardElementsAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return groupWhiteboardElementsAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('clear_whiteboard', {
    describe: () => 'Clear Whiteboard',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { clearWhiteboardAiHandler } =
        await import('@ext/whiteboard/renderer/whiteboardAiActions');
      return clearWhiteboardAiHandler.run(action, runCtx);
    }
  });
}
