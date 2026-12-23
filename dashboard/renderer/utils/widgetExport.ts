import type { DashboardWidget, FieldInfo } from '@shared/types/query.types';
import { applyTransformations } from '@ext/dashboard/renderer/utils/dashboard';
import { generateExportData } from '@host/renderer/query';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { alertHostDialog, writeHostClipboardText } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('widget-export');

export interface WidgetExportDeps {
  saveDialog?: (options: {
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{ success: boolean; data?: string; error?: string }>;
  writeFile?: (req: {
    filePath: string;
    content: string | Uint8Array;
  }) => Promise<{ success: boolean; error?: string }>;
  writeClipboard?: (text: string) => Promise<void>;
  notifyError?: (message: string) => void | Promise<void>;
}

export function formatExportTimestamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  const seconds = pad(d.getSeconds());
  return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}`;
}

export function sanitizeWidgetFilename(title: string | undefined, date = new Date()): string {
  const cleanTitle =
    (title ?? '')
      .trim()
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f/\\?%*:|"<>]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      // A long title (a pasted query) must still leave room for the timestamp under the 255-byte file name limit.
      .slice(0, 80)
      .replace(/_+$/g, '') || 'widget';
  return `${cleanTitle}_${formatExportTimestamp(date)}`;
}

export function getWidgetExportState(widget: DashboardWidget | undefined): {
  disabled: boolean;
  tooltip: string;
} {
  if (!widget) {
    return { disabled: true, tooltip: 'No widget' };
  }
  if (widget.isRunning) {
    return { disabled: true, tooltip: 'Cannot export while query is running' };
  }
  const effective = applyTransformations(widget.output || null, widget.transformations);
  if (!effective || !effective.rows || effective.rows.length === 0) {
    return { disabled: true, tooltip: 'No data to export' };
  }
  const held = effective.rows.length;
  return {
    disabled: false,
    tooltip: widget.output?.truncated
      ? `Export data (only the ${held.toLocaleString()} rows held for this widget, the query returned more)`
      : 'Export data'
  };
}

export function getWidgetExportRowsAndFields(widget: DashboardWidget): {
  rows: Record<string, unknown>[];
  fields: FieldInfo[];
} {
  const effective = applyTransformations(widget.output || null, widget.transformations);
  const rows = effective?.rows ?? [];
  const fields: FieldInfo[] =
    effective?.fields && effective.fields.length > 0
      ? effective.fields
      : Object.keys(rows[0] || {}).map(name => ({ name, type: 'VARCHAR', nullable: true }));
  return { rows, fields };
}

export async function exportWidgetData(
  widget: DashboardWidget,
  format: 'csv' | 'json' | 'tsv',
  deps?: WidgetExportDeps
): Promise<void> {
  const state = getWidgetExportState(widget);
  if (state.disabled) {
    return;
  }

  const { rows, fields } = getWidgetExportRowsAndFields(widget);
  if (rows.length === 0) {
    return;
  }

  const notifyError =
    deps?.notifyError ?? (msg => alertHostDialog({ title: 'Export Error', message: msg }));

  try {
    if (format === 'tsv') {
      // Unquoted TSV: a tab or line break inside a cell would shift columns or split the row.
      const tsvRows = rows.map(row =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k,
            typeof v === 'string' ? v.replace(/[\t\r\n]+/g, ' ') : v
          ])
        )
      );
      const data = await generateExportData(tsvRows, fields, {
        format: 'delimited',
        includeColumns: true,
        includeAutoIncrement: true,
        removeLinebreaks: false,
        fieldSeparator: '\t',
        encloser: '',
        lineTerminator: '\n',
        nullValue: '',
        utf8Bom: false
      });
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data);

      if (deps?.writeClipboard) {
        await deps.writeClipboard(text);
      } else {
        const res = await writeHostClipboardText(text);
        if (!res.success) {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            throw new Error(res.error || 'Failed to copy to the clipboard');
          }
        }
      }
      return;
    }

    const exportFormat = format === 'csv' ? 'csv' : 'json';
    const data = await generateExportData(rows, fields, {
      format: exportFormat,
      includeColumns: true,
      includeAutoIncrement: true,
      removeLinebreaks: false,
      fieldSeparator: ',',
      encloser: '"',
      lineTerminator: '\n',
      nullValue: format === 'json' ? 'null' : '',
      utf8Bom: false
    });

    const baseFilename = sanitizeWidgetFilename(widget.title);
    const ext = format === 'csv' ? 'csv' : 'json';
    const defaultPath = `${baseFilename}.${ext}`;

    if (deps?.saveDialog && deps?.writeFile) {
      const res = await deps.saveDialog({
        defaultPath,
        filters: [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }]
      });
      if (!res.success || !res.data) return;
      const writeRes = await deps.writeFile({ filePath: res.data, content: data });
      if (!writeRes.success) {
        throw new Error(writeRes.error || 'Failed to write the file');
      }
      return;
    }

    const filePath = await showSaveFileDialog({
      defaultPath,
      filters: [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }]
    });
    if (!filePath) return;

    await writeLocalFile(filePath, data);
  } catch (err) {
    log.error('Failed to export widget data', err);
    await notifyError('Failed to export: ' + errorMessage(err));
  }
}
