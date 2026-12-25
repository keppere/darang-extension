// @vitest-environment happy-dom
import { StrictMode, lazy } from 'react';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import {
  registerWidgetSource,
  type WidgetSourceDef,
  type WidgetSourceRows
} from '@host/renderer/widgetSources';
import { serializeDashboard } from '@ext/dashboard/shared/dashboardSerialization';
import { isWidgetDataInvalidated } from '../dashboard.store';
import { withExplicitSources } from '../utils/dashboardMigration';
import { previewSource } from '../widget-config-drawer/previewSource';
import { PreviewRunTracker } from '../widget-config-drawer/previewRun';
import { WidgetBody } from '../WidgetBody';
import { DashboardRunner } from './DashboardRunner';
import { runWidget } from './executeWidget';
import { useSourceWidgets } from './useSourceWidgets';

const ROWS: WidgetSourceRows = {
  rows: [{ a: 1 }],
  fields: [{ name: 'a', type: 'number', nullable: true }],
  executionTimeMs: 3,
  truncated: false,
  totalRows: 1
};

const widget = (over: Partial<DashboardWidget> = {}): DashboardWidget => ({
  id: 'w1',
  title: 'W',
  type: 'table',
  sql: '',
  x: 0,
  y: 0,
  w: 6,
  h: 3,
  source: { kind: 'acme.feed', config: { feedId: 'f1' } },
  ...over
});

const registered: { dispose(): void }[] = [];
function register(read: WidgetSourceDef['read']) {
  const registration = registerWidgetSource('acme', {
    id: 'feed',
    label: 'Feed',
    editor: lazy(async () => ({ default: () => null })),
    read
  });
  registered.push(registration);
  return registration;
}

afterEach(() => {
  cleanup();
  registered.splice(0).forEach(registration => registration.dispose());
});

describe('running a widget that takes rows from an extension', () => {
  const makeDeps = (runner = new DashboardRunner()) => ({
    runner,
    getConnectionConfig: vi.fn(),
    isConnected: vi.fn(),
    connect: vi.fn(),
    executeWidget: vi.fn(),
    setRunning: vi.fn(),
    setOutput: vi.fn(),
    setError: vi.fn()
  });

  it('reads its source, and never the query beside it', async () => {
    const read = vi.fn(async () => ROWS);
    register(read);
    const deps = makeDeps();
    const result = await runWidget(
      deps,
      widget({ sql: 'SELECT 1', connectionId: 'c', maxRows: 7 })
    );
    expect(result.status).toBe('ok');
    expect(read).toHaveBeenCalledWith(
      { feedId: 'f1' },
      { signal: expect.any(AbortSignal), maxRows: 7 }
    );
    expect(deps.setOutput).toHaveBeenCalledWith('w1', ROWS);
    expect(deps.executeWidget).not.toHaveBeenCalled();
  });

  it('shows what the source says went wrong', async () => {
    register(async () => Promise.reject(new Error('It answered 500.')));
    const deps = makeDeps();
    await runWidget(deps, widget());
    expect(deps.setError).toHaveBeenCalledWith('w1', 'It answered 500.');
  });

  it('stops the read when a newer run replaces it', async () => {
    const signals: AbortSignal[] = [];
    register((_config, { signal }) => {
      signals.push(signal);
      return signals.length === 1 ? new Promise<never>(() => {}) : Promise.resolve(ROWS);
    });
    const deps = makeDeps();
    const first = runWidget(deps, widget());
    const second = runWidget(deps, widget());
    expect((await first).status).toBe('superseded');
    expect((await second).status).toBe('ok');
    expect(signals[0].aborted).toBe(true);
  });

  it('does nothing while its extension is not running', async () => {
    const deps = makeDeps();
    expect(await runWidget(deps, widget())).toEqual({
      status: 'skipped',
      reason: 'missing_source'
    });
    expect(deps.setError).not.toHaveBeenCalled();
    expect(deps.setRunning).not.toHaveBeenCalled();
  });
});

describe('the first run', () => {
  let visibility: DocumentVisibilityState;
  beforeEach(() => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });
  afterEach(() => vi.restoreAllMocks());

  const mount = (isTabActive: boolean) => {
    const run = vi.fn();
    const widgets = [widget(), widget({ id: 'sql', source: undefined, sql: 'SELECT 1' })];
    const hook = renderHook(
      (props: { isTabActive: boolean }) => useSourceWidgets({ widgets, run, ...props }),
      { initialProps: { isTabActive } }
    );
    return { run, ...hook };
  };

  it('waits until the dashboard is seen, and happens once', () => {
    register(async () => ROWS);
    const { run, rerender } = mount(false);
    expect(run).not.toHaveBeenCalled();
    rerender({ isTabActive: true });
    expect(run.mock.calls.map(([w]) => w.id)).toEqual(['w1']);
    rerender({ isTabActive: false });
    rerender({ isTabActive: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not happen in a hidden window', () => {
    register(async () => ROWS);
    visibility = 'hidden';
    const { run } = mount(true);
    expect(run).not.toHaveBeenCalled();
    visibility = 'visible';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('happens when the extension starts, and again when it is updated', () => {
    const { run } = mount(true);
    expect(run).not.toHaveBeenCalled();
    let registration: ReturnType<typeof register> | undefined;
    act(() => {
      registration = register(async () => ROWS);
    });
    expect(run).toHaveBeenCalledTimes(1);
    act(() => {
      registration?.dispose();
      registration = register(async () => ROWS);
    });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('without the extension', () => {
  it('the widget says what it needs, also over an old error', () => {
    render(
      <StrictMode>
        <WidgetBody widget={widget({ error: 'old' })} theme="dark" />
      </StrictMode>
    );
    expect(screen.getByTestId('contribution-missing').textContent).toContain('“Acme”');
    expect(screen.queryByTestId('widget-error')).toBeNull();
    act(() => void register(async () => ROWS));
    expect(screen.queryByTestId('contribution-missing')).toBeNull();
    expect(screen.getByTestId('widget-error').textContent).toBe('old');
  });

  it('the widget is saved as it was', () => {
    const saved = widget({ source: { kind: 'acme.feed', config: { feedId: 'f1', later: [1] } } });
    const doc: DashboardDocument = {
      version: 2,
      metadata: {
        title: 'D',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        defaultConnectionId: 'c1'
      },
      widgets: [saved]
    } as DashboardDocument;
    const opened = withExplicitSources(JSON.parse(serializeDashboard(doc)) as DashboardDocument);
    expect(JSON.parse(serializeDashboard(opened)).widgets).toEqual([
      JSON.parse(JSON.stringify(saved))
    ]);
  });
});

describe('undo and redo', () => {
  const doc = {} as DashboardDocument;
  it('reads again only when the source or its limit changed', () => {
    const other = { kind: 'acme.feed', config: { feedId: 'f2' } };
    expect(isWidgetDataInvalidated(widget(), undefined, doc, doc)).toBe(true);
    expect(isWidgetDataInvalidated(widget({ x: 3 }), widget(), doc, doc)).toBe(false);
    expect(isWidgetDataInvalidated(widget({ source: other }), widget(), doc, doc)).toBe(true);
    expect(isWidgetDataInvalidated(widget({ source: undefined }), widget(), doc, doc)).toBe(true);
    expect(isWidgetDataInvalidated(widget({ maxRows: 5 }), widget(), doc, doc)).toBe(true);
  });
});

describe('the preview of a source', () => {
  it('is stopped by the next one, whose result counts', async () => {
    const signals: AbortSignal[] = [];
    register((_config, { signal }) => {
      signals.push(signal);
      return new Promise((resolve, reject) => {
        if (signals.length === 2) resolve(ROWS);
        signal.addEventListener('abort', () => reject(new Error('stopped')));
      });
    });
    const tracker = new PreviewRunTracker({ cancel: vi.fn() });
    const source = { kind: 'acme.feed', config: {} };
    const first = previewSource(tracker, source, 10);
    const second = previewSource(tracker, source, 10);
    expect(await first).toEqual({ status: 'stale' });
    expect(signals[0].aborted).toBe(true);
    expect(await second).toEqual({ status: 'ok', output: ROWS });
  });
});
