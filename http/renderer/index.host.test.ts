// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

import type { AnyDocumentKindUi } from '@host/renderer/documentKinds';
import type { LauncherApp } from '@host/renderer/launcherApps';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { NotebookBlockDef } from '@host/renderer/notebookBlocks';
import type { SidebarSectionDef } from '@host/renderer/sidebarSections';
import type { WidgetSourceDef } from '@host/renderer/widgetSources';
import type { AnyTabKindDef } from '@host/renderer/tabKinds';
import { httpShared } from '../shared';
import { httpRenderer, httpRendererPack } from './index';

it('registers the connection kind, the collection document and the tabs that show it', () => {
  const kinds = vi.fn();
  const shared = vi.fn();
  const tabKinds = vi.fn<(def: AnyTabKindDef) => void>();
  const documentKinds = vi.fn<(def: AnyDocumentKindUi) => void>();
  const appEffects = vi.fn();
  const sidebarSections = vi.fn<(def: SidebarSectionDef) => void>();
  const launcherApps = vi.fn<(app: LauncherApp) => void>();
  const aiActions = vi.fn();
  const notebookBlocks = vi.fn<(def: NotebookBlockDef) => void>();
  const widgetSources = vi.fn<(def: WidgetSourceDef) => void>();
  httpRenderer.activate({
    kinds: { register: kinds },
    shared: { register: shared },
    tabKinds: { register: tabKinds },
    documentKinds: { register: documentKinds },
    appEffects: { register: appEffects },
    sidebarSections: { register: sidebarSections },
    launcherApps: { register: launcherApps },
    aiActions: { register: aiActions },
    notebookBlocks: { register: notebookBlocks },
    widgetSources: { register: widgetSources }
  } as unknown as RendererContext);

  expect(kinds).toHaveBeenCalledWith(httpRendererPack);
  expect(shared).toHaveBeenCalledWith(httpShared);
  expect(aiActions.mock.calls.map(([type]) => type)).toEqual([
    'draft_http_request',
    'open_http_request',
    'draft_http_checks',
    'draft_http_script',
    'http_mock_server'
  ]);
  expect(tabKinds.mock.calls.map(([def]) => [def.id, def.persisted])).toEqual([
    ['http-collection', true],
    ['http-request', true],
    ['http-history', true],
    ['http-run', false],
    ['http-mock', true]
  ]);
  expect(documentKinds.mock.calls.map(([def]) => [def.id, def.tabKind])).toEqual([
    ['http-collection', 'http-collection']
  ]);
  expect(sidebarSections.mock.calls.map(([def]) => def.prefix)).toEqual(['http-collection:']);
  // Saved in notebooks and dashboards.
  expect(notebookBlocks.mock.calls.map(([def]) => def.id)).toEqual(['request']);
  expect(widgetSources.mock.calls.map(([def]) => def.id)).toEqual(['request']);
  expect(appEffects).toHaveBeenCalledTimes(8);
  expect(launcherApps.mock.calls.map(([app]) => app.id)).toEqual(httpShared.launcherAppIds);
});

it('lists what is open of a collection in the section of that collection', () => {
  const tabKinds = vi.fn<(def: AnyTabKindDef) => void>();
  const others = { register: vi.fn() };
  httpRenderer.activate(
    new Proxy({} as RendererContext, {
      get: (_target, name) => (name === 'tabKinds' ? { register: tabKinds } : others)
    })
  );
  const kinds = new Map(tabKinds.mock.calls.map(([def]) => [def.id as string, def]));
  const sectionOf = (kind: string, payload: object) =>
    kinds.get(kind)?.sectionKey?.(payload as never);
  expect(sectionOf('http-collection', { docId: 'c1' })).toBe('http-collection:c1');
  for (const kind of ['http-request', 'http-run', 'http-mock', 'http-history']) {
    expect(sectionOf(kind, { collectionId: 'c1' })).toBe('http-collection:c1');
  }
  expect(sectionOf('http-request', { collectionId: 'scratch:1' })).toBeUndefined();
  expect(sectionOf('http-history', {})).toBeUndefined();
});
