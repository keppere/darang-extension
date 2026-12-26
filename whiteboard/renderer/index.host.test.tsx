// @vitest-environment happy-dom
import { StrictMode, Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: (_target, _prop) => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

import type { RendererContext } from '@host/renderer/lifecycle';
import type { AnyDocumentKindUi } from '@host/renderer/documentKinds';
import type { AnyTabKindDef, TabKindDef } from '@host/renderer/tabKinds';
import { useWhiteboardStore } from './whiteboard.store';
import { whiteboardRenderer } from './index';

describe('whiteboardRenderer', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('registers whiteboard tab kind, document kind, app effect, and key owner', async () => {
    const tabKinds: AnyTabKindDef[] = [];
    const documentKinds: AnyDocumentKindUi[] = [];
    const appEffects: unknown[] = [];
    const keyOwners: Array<() => boolean> = [];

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
      aiActions: { register: () => ({ dispose: () => {} }) },
      notebookBlocks: { register: () => ({ dispose: () => {} }) },
      widgetSources: { register: () => ({ dispose: () => {} }) },
      menuActions: { register: () => ({ dispose: () => {} }) },
      dialects: { register: () => ({ dispose: () => {} }) },
      kinds: { register: () => ({ dispose: () => {} }) },
      sidebarSections: { register: () => ({ dispose: () => {} }) },
      shared: { register: () => ({ dispose: () => {} }) },
      keyOwnership: {
        register: owner => {
          keyOwners.push(owner);
          return { dispose: () => {} };
        }
      }
    };

    whiteboardRenderer.activate(ctx);

    expect(tabKinds).toHaveLength(1);
    expect(documentKinds).toHaveLength(1);
    expect(appEffects).toHaveLength(1);
    expect(keyOwners).toHaveLength(1);

    const tabDef = tabKinds.find((d): d is TabKindDef<'whiteboard'> => d.id === 'whiteboard')!;
    expect(tabDef.id).toBe('whiteboard');
    expect(tabDef.persisted).toBe(true);
    expect(tabDef.pinned).toBeFalsy();
    expect(tabDef.singleton).toBeFalsy();

    // Claims v1 records from either whiteboardDocId or cloudDocumentId, and rejects missing docId.
    expect(tabDef.migrateV1?.({ isWhiteboardTab: true, whiteboardDocId: 'doc-1' })).toEqual({
      docId: 'doc-1'
    });
    expect(tabDef.migrateV1?.({ isWhiteboardTab: true, cloudDocumentId: 'doc-2' })).toEqual({
      docId: 'doc-2'
    });
    expect(tabDef.migrateV1?.({ isWhiteboardTab: true })).toBeUndefined();
    expect(tabDef.migrateV1?.({ isNotebookTab: true, cloudDocumentId: 'nb-1' })).toBeUndefined();

    // Key ownership tracks focus inside the whiteboard container.
    expect(keyOwners[0]()).toBe(false);
    const wbEl = document.createElement('div');
    wbEl.dataset.testid = 'whiteboard';
    wbEl.tabIndex = 0;
    document.body.appendChild(wbEl);
    wbEl.focus();
    expect(keyOwners[0]()).toBe(true);

    // saveFailed / subscribeSaveFailed react only to saveError in whiteboard.store (not ordinary dirty state).
    const docUi = documentKinds[0];
    useWhiteboardStore.setState({ entries: {} });
    const listener = vi.fn();
    const unsub = docUi.subscribeSaveFailed!(listener);
    expect(docUi.saveFailed!('wb-err-1')).toBe(false);
    useWhiteboardStore.getState().markLoaded('wb-err-1', {
      cloudDocumentId: 'doc-1',
      savedContent: '{}',
      byteLength: 2,
      readOnly: false
    });
    useWhiteboardStore.getState().setDirtyState('wb-err-1', {
      dirty: true,
      dirtyRevision: 1,
      byteLength: 20
    });
    expect(docUi.saveFailed!('wb-err-1')).toBe(false);
    useWhiteboardStore.getState().setSaveError('wb-err-1', 'Disk full');
    expect(docUi.saveFailed!('wb-err-1')).toBe(true);
    expect(listener).toHaveBeenCalled();
    unsub();

    // Lazy wrapper mounts cleanly under React StrictMode.
    const Component = tabDef.component;
    render(
      <StrictMode>
        <Suspense fallback={null}>
          <Component
            tabId="wb-strict-1"
            title="Board"
            isActive={true}
            payload={{ docId: 'doc-strict' }}
          />
        </Suspense>
      </StrictMode>
    );
    expect(
      await screen.findByTestId('whiteboard-loading', undefined, { timeout: 10_000 })
    ).toBeTruthy();
  });
});
