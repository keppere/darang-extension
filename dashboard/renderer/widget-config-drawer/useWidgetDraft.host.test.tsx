// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import { renderHook, act } from '@testing-library/react';
import type * as monaco from 'monaco-editor';
import type { DashboardWidget } from '@shared/types/query.types';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { useWidgetDraft } from './useWidgetDraft';

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { queryApi } = await import('@renderer/bridge/query.api');
const { api } = await import('@renderer/bridge/api');

describe('useWidgetDraft — live editor SQL & isDirty regression', () => {
  const baseWidget: DashboardWidget = {
    id: 'w-1',
    title: 'Test Widget',
    type: 'stat',
    sql: 'SELECT 1 AS initial_val',
    connectionId: 'c-1',
    x: 0,
    y: 0,
    w: 6,
    h: 4
  };

  beforeEach(() => {
    vi.spyOn(api.schema, 'databases').mockResolvedValue({ success: true, data: [] });
    const config = { id: 'c-1', name: 'Postgres', dialect: 'postgresql' } as ConnectionConfig;
    useConnectionsStore.setState({
      configs: [config],
      states: { 'c-1': { config, status: 'connected' } }
    });
    vi.spyOn(queryApi, 'executeWidget').mockResolvedValue({
      rows: [{ id: 1 }],
      fields: [],
      executionTimeMs: 10,
      truncated: false,
      totalRows: 1
    });
    vi.spyOn(queryApi, 'cancelWidget').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Run uses editor.getValue() when it differs from the state', async () => {
    const { result } = renderHook(() =>
      useWidgetDraft({
        widget: baseWidget,
        onSave: vi.fn(),
        onClose: vi.fn()
      })
    );

    // Simulate Monaco editor holding text edited on screen before onChange debounces
    result.current.editorRef.current = {
      getValue: () => 'SELECT 999 AS edited_on_screen'
    } as monaco.editor.IStandaloneCodeEditor;

    await act(async () => {
      await result.current.handleRunQuery();
    });

    expect(queryApi.executeWidget).toHaveBeenCalledTimes(1);
    expect(queryApi.executeWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'c-1',
        sql: 'SELECT 999 AS edited_on_screen'
      })
    );
  });

  it('saves on close what the editor holds even before its debounced change reached the draft', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    const { result } = renderHook(() => useWidgetDraft({ widget: baseWidget, onSave, onClose }));

    result.current.editorRef.current = {
      getValue: () => 'DELETE FROM typed_just_before_close'
    } as monaco.editor.IStandaloneCodeEditor;
    expect(result.current.isDirty).toBe(false);

    act(() => {
      result.current.handleRequestClose();
    });

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ sql: 'DELETE FROM typed_just_before_close' })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('marks draft as dirty after setSql and handleRequestClose calls onSave with the new SQL', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    const { result } = renderHook(() =>
      useWidgetDraft({
        widget: baseWidget,
        onSave,
        onClose
      })
    );

    expect(result.current.isDirty).toBe(false);

    act(() => {
      result.current.setSql('SELECT 2 AS updated_query');
    });

    expect(result.current.isDirty).toBe(true);

    act(() => {
      result.current.handleRequestClose();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: 'SELECT 2 AS updated_query'
      })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('running a preview and closing applies nothing: a result is not an edit', async () => {
    const onSave = vi.fn();
    const widget: DashboardWidget = {
      ...baseWidget,
      xAxisColumn: 'id',
      labelColumn: 'id',
      valueColumn: 'id',
      yAxisColumns: ['id']
    };
    vi.mocked(queryApi.executeWidget).mockResolvedValue({
      rows: [{ id: 1 }],
      fields: [{ name: 'id', type: 'integer', nullable: false }],
      executionTimeMs: 10,
      truncated: false,
      totalRows: 1
    });
    const { result } = renderHook(() => useWidgetDraft({ widget, onSave, onClose: vi.fn() }));

    await act(async () => {
      await result.current.handleRunQuery();
    });
    expect(result.current.previewOutput?.rows).toHaveLength(1);
    act(() => result.current.handleRequestClose());

    expect(onSave).not.toHaveBeenCalled();
  });

  it('a widget without a connection asks for one and runs nothing', async () => {
    const { result } = renderHook(() =>
      useWidgetDraft({
        widget: { ...baseWidget, connectionId: undefined },
        onSave: vi.fn(),
        onClose: vi.fn()
      })
    );
    await act(async () => {
      await result.current.handleRunQuery();
    });
    expect(result.current.runError).toBe('Choose a connection for this widget.');
    expect(queryApi.executeWidget).not.toHaveBeenCalled();
  });

  it('follows a connection the assistant changes while the drawer is open', () => {
    const { result, rerender } = renderHook(
      ({ widget }) => useWidgetDraft({ widget, onSave: vi.fn(), onClose: vi.fn() }),
      { initialProps: { widget: baseWidget } }
    );
    rerender({ widget: { ...baseWidget, connectionId: 'c-2', database: 'sales' } });
    expect(result.current.connectionId).toBe('c-2');
    expect(result.current.database).toBe('sales');
  });

  describe('an edit leaves the settings it did not touch as they were stored', () => {
    function savedAfter(
      widget: DashboardWidget,
      edit: (draft: ReturnType<typeof useWidgetDraft>) => void
    ): DashboardWidget {
      const onSave = vi.fn();
      const { result } = renderHook(() => useWidgetDraft({ widget, onSave, onClose: vi.fn() }));
      act(() => edit(result.current));
      act(() => result.current.handleRequestClose());
      expect(onSave).toHaveBeenCalledTimes(1);
      // As the document stores it: a key without a value is no key.
      return JSON.parse(JSON.stringify({ ...widget, ...onSave.mock.calls[0][0] }));
    }
    const rename = (draft: ReturnType<typeof useWidgetDraft>) => draft.setTitle('New name');

    it('writes no settings into a widget that has none', () => {
      const saved = savedAfter(baseWidget, rename);
      expect(saved.title).toBe('New name');
      expect(saved.options ?? {}).toEqual({});
      expect(saved.fieldConfig?.defaults ?? {}).toEqual({});
    });

    it('keeps stored decimals, a unit and bounds held only in the options, and keys it does not know', () => {
      const widget: DashboardWidget = {
        ...baseWidget,
        options: { unit: 'percent', min: 10, max: 90 },
        fieldConfig: { defaults: { decimals: 2, custom: { a: 1 } } }
      };
      const saved = savedAfter(widget, rename);
      expect(saved.options).toEqual(widget.options);
      expect(saved.fieldConfig).toEqual(widget.fieldConfig);
    });

    it('writes decimals once they are chosen, and none again once they are cleared', () => {
      const chosen = savedAfter(baseWidget, draft => draft.setDecimals(0));
      expect(chosen.fieldConfig?.defaults).toEqual({ decimals: 0 });
      const cleared = savedAfter(chosen, draft => draft.setDecimals(undefined));
      expect(cleared.fieldConfig?.defaults).toEqual({});
    });

    it('writes the threshold steps the panel lists once the chart is told to use them', () => {
      const saved = savedAfter(baseWidget, draft => draft.setOptions({ thresholdsStyle: 'line' }));
      expect(saved.fieldConfig?.defaults?.thresholds?.steps.map(s => s.value)).toEqual([null, 80]);
    });

    it('keeps a legend hidden that the assistant hid, also when another setting of it changes', () => {
      const widget = { ...baseWidget, options: { showLegend: false } };
      const saved = savedAfter(widget, draft => draft.setLegendPlacement('top'));
      expect(saved.options?.legend).toMatchObject({ show: false, placement: 'top' });
    });

    it('writes a changed unit, bound and legend', () => {
      const saved = savedAfter(baseWidget, draft => {
        draft.setUnit('percent');
        draft.setMaxBound('50');
        draft.setLegendPlacement('top');
      });
      expect(saved.options).toMatchObject({
        unit: 'percent',
        max: 50,
        legend: { placement: 'top' }
      });
      expect(saved.fieldConfig?.defaults).toEqual({ unit: 'percent', max: 50 });
    });
  });
});
