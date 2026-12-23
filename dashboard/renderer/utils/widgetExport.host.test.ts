// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});
import type { DashboardWidget } from '@shared/types/query.types';
import {
  sanitizeWidgetFilename,
  formatExportTimestamp,
  getWidgetExportState,
  getWidgetExportRowsAndFields,
  exportWidgetData
} from './widgetExport';

describe('widgetExport', () => {
  const sampleDate = new Date(2026, 9, 16, 14, 5, 9); // 2026-10-16 14:05:09

  describe('formatExportTimestamp', () => {
    it('formats date to YYYY-MM-DD_HH-mm-ss with zero padding', () => {
      expect(formatExportTimestamp(sampleDate)).toBe('2026-10-16_14-05-09');
    });
  });

  describe('sanitizeWidgetFilename', () => {
    it('cleans special characters, collapses spaces and underscores', () => {
      const filename = sanitizeWidgetFilename('  Sales: Q3 / Region * West?  ', sampleDate);
      expect(filename).toBe('Sales_Q3_Region_West_2026-10-16_14-05-09');
    });

    it('falls back to "widget" when title is missing or empty', () => {
      expect(sanitizeWidgetFilename(undefined, sampleDate)).toBe('widget_2026-10-16_14-05-09');
      expect(sanitizeWidgetFilename('', sampleDate)).toBe('widget_2026-10-16_14-05-09');
      expect(sanitizeWidgetFilename('   ***   ', sampleDate)).toBe('widget_2026-10-16_14-05-09');
    });
  });

  describe('getWidgetExportState', () => {
    const baseWidget: DashboardWidget = {
      id: 'w-1',
      title: 'Active Users',
      type: 'table',
      sql: 'SELECT * FROM users',
      x: 0,
      y: 0,
      w: 6,
      h: 4
    };

    it('returns disabled when widget is undefined', () => {
      const state = getWidgetExportState(undefined);
      expect(state.disabled).toBe(true);
      expect(state.tooltip).toBe('No widget');
    });

    it('returns disabled when widget is running', () => {
      const state = getWidgetExportState({
        ...baseWidget,
        isRunning: true,
        output: {
          fields: [{ name: 'id', type: 'INT', nullable: true }],
          rows: [{ id: 1 }],
          totalRows: 1,
          executionTimeMs: 10
        }
      });
      expect(state.disabled).toBe(true);
      expect(state.tooltip).toBe('Cannot export while query is running');
    });

    it('returns disabled when output has no rows', () => {
      const state = getWidgetExportState({
        ...baseWidget,
        output: {
          fields: [{ name: 'id', type: 'INT', nullable: true }],
          rows: [],
          totalRows: 0,
          executionTimeMs: 10
        }
      });
      expect(state.disabled).toBe(true);
      expect(state.tooltip).toBe('No data to export');
    });

    it('returns disabled when transformations filter out all rows', () => {
      const state = getWidgetExportState({
        ...baseWidget,
        output: {
          fields: [{ name: 'status', type: 'VARCHAR', nullable: true }],
          rows: [{ status: 'inactive' }],
          totalRows: 1,
          executionTimeMs: 10
        },
        transformations: [
          {
            id: 'filterByValue',
            options: { column: 'status', operator: 'equals', value: 'active' }
          }
        ]
      });
      expect(state.disabled).toBe(true);
      expect(state.tooltip).toBe('No data to export');
    });

    it('returns enabled when output has rows and is not running', () => {
      const state = getWidgetExportState({
        ...baseWidget,
        output: {
          fields: [{ name: 'id', type: 'INT', nullable: true }],
          rows: [{ id: 1 }],
          totalRows: 1,
          executionTimeMs: 10
        }
      });
      expect(state.disabled).toBe(false);
      expect(state.tooltip).toBe('Export data');
    });
  });

  describe('getWidgetExportRowsAndFields', () => {
    it('returns transformed rows and fields when transformations exist', () => {
      const widget: DashboardWidget = {
        id: 'w-1',
        title: 'Revenue',
        type: 'line',
        sql: 'SELECT * FROM revenue',
        x: 0,
        y: 0,
        w: 6,
        h: 4,
        output: {
          fields: [
            { name: 'old_name', type: 'VARCHAR', nullable: true },
            { name: 'amount', type: 'INT', nullable: true }
          ],
          rows: [
            { old_name: 'Product A', amount: 100 },
            { old_name: 'Product B', amount: 200 }
          ],
          totalRows: 2,
          executionTimeMs: 15
        },
        transformations: [
          {
            id: 'renameFields',
            options: { renameMap: { old_name: 'product_name' } }
          }
        ]
      };

      const { rows, fields } = getWidgetExportRowsAndFields(widget);
      expect(fields.map(f => f.name)).toEqual(['product_name', 'amount']);
      expect(rows).toEqual([
        { product_name: 'Product A', amount: 100 },
        { product_name: 'Product B', amount: 200 }
      ]);
    });
  });

  describe('exportWidgetData', () => {
    const populatedWidget: DashboardWidget = {
      id: 'w-1',
      title: 'Monthly Metrics',
      type: 'table',
      sql: 'SELECT * FROM metrics',
      x: 0,
      y: 0,
      w: 6,
      h: 4,
      output: {
        fields: [
          { name: 'month', type: 'VARCHAR', nullable: true },
          { name: 'users', type: 'INT', nullable: true }
        ],
        rows: [
          { month: 'Jan', users: 150 },
          { month: 'Feb', users: 280 }
        ],
        totalRows: 2,
        executionTimeMs: 20
      }
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('keeps a cell with a tab or line break on one TSV row and column', async () => {
      const writeClipboard = vi.fn().mockResolvedValue(undefined);
      const widget: DashboardWidget = {
        ...populatedWidget,
        output: {
          ...populatedWidget.output!,
          rows: [{ month: 'Jan\tFeb\nMar', users: 1 }]
        }
      };
      await exportWidgetData(widget, 'tsv', { writeClipboard });
      expect(writeClipboard.mock.calls[0][0]).toBe('month\tusers\nJan Feb Mar\t1');
    });

    it('exports a BigInt cell to JSON instead of throwing', async () => {
      const writeFile = vi.fn().mockResolvedValue({ success: true });
      const notifyError = vi.fn();
      const widget: DashboardWidget = {
        ...populatedWidget,
        output: {
          ...populatedWidget.output!,
          fields: [{ name: 'id', type: 'BIGINT', nullable: false }],
          rows: [{ id: 9007199254740993n }]
        }
      };
      await exportWidgetData(widget, 'json', {
        saveDialog: vi.fn().mockResolvedValue({ success: true, data: '/tmp/x.json' }),
        writeFile,
        notifyError
      });
      expect(notifyError).not.toHaveBeenCalled();
      expect(String(writeFile.mock.calls[0][0].content)).toContain('9007199254740993');
    });

    it('says in the tooltip when the widget holds only part of the result', () => {
      const widget: DashboardWidget = {
        ...populatedWidget,
        output: { ...populatedWidget.output!, truncated: true, totalRows: 50000 }
      };
      expect(getWidgetExportState(widget).tooltip).toMatch(/only the 2 rows/);
      expect(getWidgetExportState(populatedWidget).tooltip).toBe('Export data');
    });

    it('caps a long title and strips control characters from the file name', () => {
      const name = sanitizeWidgetFilename('SELECT ' + 'x'.repeat(300) + '\u0007', sampleDate);
      expect(name.length).toBeLessThan(120);
      // eslint-disable-next-line no-control-regex
      expect(/[\u0000-\u001f]/.test(name)).toBe(false);
      expect(name.endsWith('_2026-10-16_14-05-09')).toBe(true);
    });

    it('exports CSV to selected file path', async () => {
      const saveDialog = vi.fn().mockResolvedValue({ success: true, data: '/path/to/metrics.csv' });
      const writeFile = vi.fn().mockResolvedValue({ success: true });
      const notifyError = vi.fn();

      await exportWidgetData(populatedWidget, 'csv', {
        saveDialog,
        writeFile,
        notifyError
      });

      expect(saveDialog).toHaveBeenCalledTimes(1);
      expect(saveDialog.mock.calls[0][0].defaultPath).toMatch(
        /^Monthly_Metrics_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/
      );
      expect(writeFile).toHaveBeenCalledTimes(1);
      expect(writeFile.mock.calls[0][0].filePath).toBe('/path/to/metrics.csv');
      const content = String(writeFile.mock.calls[0][0].content);
      expect(content).toContain('"month","users"');
      expect(content).toContain('"Jan","150"');
      expect(content).toContain('"Feb","280"');
      expect(notifyError).not.toHaveBeenCalled();
    });

    it('exports JSON to selected file path', async () => {
      const saveDialog = vi
        .fn()
        .mockResolvedValue({ success: true, data: '/path/to/metrics.json' });
      const writeFile = vi.fn().mockResolvedValue({ success: true });
      const notifyError = vi.fn();

      await exportWidgetData(populatedWidget, 'json', {
        saveDialog,
        writeFile,
        notifyError
      });

      expect(saveDialog).toHaveBeenCalledTimes(1);
      expect(saveDialog.mock.calls[0][0].defaultPath).toMatch(
        /^Monthly_Metrics_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/
      );
      expect(writeFile).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(writeFile.mock.calls[0][0].content));
      expect(parsed).toEqual([
        { month: 'Jan', users: 150 },
        { month: 'Feb', users: 280 }
      ]);
      expect(notifyError).not.toHaveBeenCalled();
    });

    it('copies tab-delimited TSV to clipboard', async () => {
      const writeClipboard = vi.fn().mockResolvedValue(undefined);
      const notifyError = vi.fn();

      await exportWidgetData(populatedWidget, 'tsv', {
        writeClipboard,
        notifyError
      });

      expect(writeClipboard).toHaveBeenCalledTimes(1);
      const tsvText = writeClipboard.mock.calls[0][0];
      expect(tsvText).toBe('month\tusers\nJan\t150\nFeb\t280');
      expect(notifyError).not.toHaveBeenCalled();
    });

    it('does not write file if save dialog is canceled', async () => {
      const saveDialog = vi.fn().mockResolvedValue({ success: true, data: undefined });
      const writeFile = vi.fn();

      await exportWidgetData(populatedWidget, 'csv', {
        saveDialog,
        writeFile
      });

      expect(saveDialog).toHaveBeenCalledTimes(1);
      expect(writeFile).not.toHaveBeenCalled();
    });

    it('notifies error when file write fails', async () => {
      const saveDialog = vi.fn().mockResolvedValue({ success: true, data: '/path/file.csv' });
      const writeFile = vi.fn().mockResolvedValue({ success: false, error: 'Disk full' });
      const notifyError = vi.fn();

      await exportWidgetData(populatedWidget, 'csv', {
        saveDialog,
        writeFile,
        notifyError
      });

      expect(notifyError).toHaveBeenCalledWith(expect.stringContaining('Disk full'));
    });
  });
});
