// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import type { LauncherWindowApp } from '@host/renderer/launcherApps';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { AnyTabKindDef } from '@host/renderer/tabKinds';
import { createUniverseApp } from './universeApp';
import { universeRenderer } from './index';

describe('the Universe launcher app', () => {
  it('opens the tab via the injected handler rather than a list in the launcher', () => {
    const onOpen = vi.fn();
    const app = createUniverseApp(onOpen);
    expect('onOpen' in app).toBe(true);
    app.onOpen();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('registers its singleton pinned tab kind and launcher app via activate()', () => {
    let registeredApp: LauncherWindowApp | undefined;
    let registeredTab: AnyTabKindDef | undefined;
    const open = vi.fn(() => 'tab-1');

    const ctx: RendererContext = {
      log: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        child: vi.fn()
      } as never,
      tabKinds: {
        register(def) {
          registeredTab = def;
          return { dispose: vi.fn() };
        }
      },
      tabs: { open, guardClose: () => ({ dispose: vi.fn() }) },
      launcherApps: {
        register(app) {
          registeredApp = app as LauncherWindowApp;
          return { dispose: vi.fn() };
        }
      },
      documentKinds: { register: () => ({ dispose: vi.fn() }) },
      appEffects: { register: () => ({ dispose: vi.fn() }) },
      keyOwnership: { register: () => ({ dispose: vi.fn() }) },
      aiActions: { register: () => ({ dispose: vi.fn() }) },
      notebookBlocks: { register: () => ({ dispose: () => {} }) },
      widgetSources: { register: () => ({ dispose: () => {} }) },
      menuActions: { register: () => ({ dispose: vi.fn() }) },
      dialects: { register: () => ({ dispose: () => {} }) },
      kinds: { register: () => ({ dispose: () => {} }) },
      sidebarSections: { register: () => ({ dispose: () => {} }) },
      shared: { register: () => ({ dispose: () => {} }) }
    };

    universeRenderer.activate(ctx);

    expect(registeredTab?.id).toBe('universe');
    expect(registeredTab?.singleton).toBe(true);
    expect(registeredTab?.pinned).toBe(true);
    expect(registeredApp?.id).toBe('universe');
    expect(registeredApp?.title).toBe('Universe');

    registeredApp?.onOpen();
    expect(open).toHaveBeenCalledWith('universe', {});
  });
});
