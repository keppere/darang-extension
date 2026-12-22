// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import { render, screen, cleanup } from '@testing-library/react';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { SetupTab } from './SetupTab';

vi.mock('./options', () => ({
  DatasourceOption: () => null,
  ChartTypeOption: () => null,
  TimeRangeOption: () => null,
  RefreshOption: () => null,
  MaxRowsOption: () => null
}));
vi.mock('./TransformationEditor', () => ({ TransformationEditor: () => null }));

const config = (id: string, dialect: ConnectionConfig['dialect']) =>
  ({ id, name: id, dialect }) as ConnectionConfig;

function renderTab(connectionId: string) {
  return render(
    <SetupTab
      type="stat"
      setType={() => {}}
      connectionId={connectionId}
      setConnectionId={() => {}}
      database="db"
      setDatabase={() => {}}
      configs={[config('pg', 'postgresql'), config('ms', 'mssql'), config('d1', 'd1')]}
      databases={[]}
      loadingDbs={false}
      xAxisColumn=""
      setXAxisColumn={() => {}}
      yAxisColumns={[]}
      setYAxisColumns={() => {}}
      labelColumn=""
      setLabelColumn={() => {}}
      valueColumn=""
      setValueColumn={() => {}}
      availableColumns={[]}
      timeRange=""
      setTimeRange={() => {}}
      refreshInterval=""
      setRefreshInterval={() => {}}
      transformations={[]}
      setTransformations={() => {}}
      timeRangeOptions={[]}
      refreshOptions={[]}
    />
  );
}

describe('SetupTab read-only disclosure', () => {
  afterEach(() => cleanup());

  it('is silent for an engine with a native read-only mode', () => {
    renderTab('pg');
    expect(screen.queryByTestId('widget-readonly-note')).toBeNull();
  });

  it.each(['ms', 'd1'])('tells the user a %s widget is checked by SQL analysis only', id => {
    renderTab(id);
    expect(screen.getByTestId('widget-readonly-note').textContent).toMatch(/SQL analysis only/);
  });
});
