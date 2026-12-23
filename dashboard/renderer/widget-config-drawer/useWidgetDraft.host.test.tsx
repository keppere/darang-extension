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
        defaultConnectionId: 'c-1',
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
    const { result } = renderHook(() =>
      useWidgetDraft({ widget: baseWidget, defaultConnectionId: 'c-1', onSave, onClose })
    );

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
        defaultConnectionId: 'c-1',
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
});
