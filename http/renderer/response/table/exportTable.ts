import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { generateExportData } from '@host/renderer/query';
import { hostDialogs } from '@host/renderer/uiState';
import { writeProblemText } from '@ext/http/shared/fileProblem';
import type { ReplyRows } from '@ext/http/shared/replyTable';
import { rowsAsJson } from '@ext/http/shared/tableValues';
import { gridOfRows } from './gridOfRows';

export const TABLE_FORMATS = [
  { id: 'csv', label: 'CSV', extension: 'csv' },
  { id: 'json', label: 'JSON', extension: 'json' },
  { id: 'jsonl', label: 'JSON lines', extension: 'jsonl' },
  { id: 'excel', label: 'Excel', extension: 'xlsx' },
  { id: 'markdown', label: 'Markdown', extension: 'md' }
] as const;

type TableFormat = (typeof TABLE_FORMATS)[number];

/** The last name in the path: `$.orders[*].lines` is a file of lines. */
export const fileNameOf = (path: string): string =>
  /([\p{L}\p{N}_-]+)(?:\[\*\])*$/u.exec(path)?.[1] ?? 'reply';

async function contentOf(table: ReplyRows, format: TableFormat['id']) {
  // The host's JSON is made for database cells: it writes a nested value as text, and a long decimal too.
  if (format === 'json' || format === 'jsonl') return rowsAsJson(table, format);
  const { fields, rows } = gridOfRows(table);
  return generateExportData(rows, fields, {
    format,
    includeColumns: true,
    includeAutoIncrement: true,
    removeLinebreaks: format === 'markdown',
    fieldSeparator: ',',
    encloser: '"',
    lineTerminator: '\n',
    nullValue: ''
  });
}

/** Asks where to save the rows and writes them there. Says so when that fails. */
export async function exportTable(
  table: ReplyRows,
  path: string,
  { id, label, extension }: TableFormat
): Promise<void> {
  try {
    const filePath = await showSaveFileDialog({
      defaultPath: `${fileNameOf(path)}.${extension}`,
      filters: [{ name: label, extensions: [extension] }]
    });
    if (filePath !== undefined) await writeLocalFile(filePath, await contentOf(table, id));
  } catch (err) {
    await hostDialogs.alert({ title: 'The rows were not saved', message: writeProblemText(err) });
  }
}
