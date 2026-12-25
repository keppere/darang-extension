// ──────────────────────────────────────────────
// previewJob.ts: looks at the start of a file that may be imported: its format, its first documents and the types in
// them. It writes nothing and never reads the whole file.
// ──────────────────────────────────────────────

import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import {
  createSchemaAnalyser,
  type InferredField
} from '@ext/dialect-mongodb/shared/schemaAnalyser';
import { guessCsvType, type CsvColumn } from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import {
  bestDelimiter,
  hasFormulaGuard,
  readCsvRecord
} from '@ext/dialect-mongodb/shared/transfer/csvText';
import { readImportDocument } from '@ext/dialect-mongodb/shared/transfer/importDocument';
import {
  MAX_CSV_FIELDS,
  type JsonFileFormat,
  type MongoFileFormat,
  type MongoImportPreview,
  type MongoImportPreviewRequest,
  type PreviewField,
  type PreviewRecord
} from '@ext/dialect-mongodb/shared/transfer/ops';
import {
  createRecordSplitter,
  startsOverLines,
  TransferFileError,
  withoutByteOrderMark,
  type FileRecord,
  type FileShape
} from '@ext/dialect-mongodb/shared/transfer/recordSplitter';
import { clipText, kindLabel, previewText } from '@ext/dialect-mongodb/shared/valueText';
import { openFile, recordChunks, type OpenFile } from './fileRecords';

/** Documents the types are taken from. */
const SAMPLE_RECORDS = 100;
const SHOWN_RECORDS = 20;
const SHOWN_FIELDS = 200;
const SHOWN_TEXT = 2_000;
const SHOWN_CELL = 200;
/** A longer document is shown on one line, which can stop early. */
const PRETTY_TEXT = 100_000;

interface Sample {
  readonly records: readonly FileRecord[];
  readonly problem?: string;
}

/** The first records: at least one, however long it is. */
async function readSample(file: OpenFile, shape: FileShape, head: Uint8Array): Promise<Sample> {
  const records: FileRecord[] = [];
  for await (const chunk of recordChunks(file, shape, head)) {
    records.push(...chunk.records);
    if (chunk.failure) return { records, problem: chunk.failure.message };
    if (records.length > 0 && chunk.bytesRead < file.totalBytes) break;
  }
  return { records: records.slice(0, SAMPLE_RECORDS) };
}

/** No text has a zero byte. A picture or an archive would otherwise be taken for a CSV file of one column. */
function assertText(head: Uint8Array): void {
  const text = withoutByteOrderMark(head);
  if (text[0] === 0x1f && text[1] === 0x8b) {
    throw new TransferFileError(
      'The file is compressed. Unpack it first and choose what was in it.'
    );
  }
  if (text.includes(0)) throw new TransferFileError('This is not a text file.');
}

function detectFormat(head: Uint8Array): MongoFileFormat {
  const text = new TextDecoder().decode(withoutByteOrderMark(head).subarray(0, 64 * 1024));
  const first = text.trimStart()[0];
  if (first === '[') return 'array';
  if (first !== '{') return 'csv';
  return startsOverLines(text) ? 'objects' : 'lines';
}

/** The delimiter that cuts the first record into the most cells. */
function detectDelimiter(head: Uint8Array): string {
  return bestDelimiter(delimiter => {
    const splitter = createRecordSplitter({ kind: 'csv', delimiter });
    let first: FileRecord | undefined;
    try {
      first = splitter.push(head)[0] ?? splitter.end()[0];
    } catch (err) {
      if (!(err instanceof TransferFileError)) throw err;
    }
    return first && 'text' in first ? first.text : '';
  });
}

function shownDocument(document: MongoObject, textLength: number): string {
  if (textLength > PRETTY_TEXT) return previewText(document, SHOWN_TEXT);
  return clipText(prettyShellText(document), SHOWN_TEXT);
}

function flatFields(fields: readonly InferredField[]): PreviewField[] {
  return fields.flatMap(field => [
    {
      path: field.path,
      types: field.types.map(({ type, count }) => `${kindLabel(type)} (${count})`).join(', ')
    },
    ...flatFields(field.fields)
  ]);
}

function documentsPreview(sample: Sample, format: JsonFileFormat) {
  const analyser = createSchemaAnalyser();
  const records: PreviewRecord[] = [];
  for (const record of sample.records) {
    const read = readImportDocument(record, { kind: format });
    if (read.ok) analyser.add([read.document]);
    if (records.length >= SHOWN_RECORDS) continue;
    records.push(
      read.ok
        ? {
            line: read.line,
            text: shownDocument(read.document, 'text' in record ? record.text.length : 0)
          }
        : { line: read.line, problem: read.reason }
    );
  }
  return { records, fields: flatFields(analyser.schema().fields).slice(0, SHOWN_FIELDS) };
}

function csvPreview(sample: Sample, delimiter: string, hasHeader: boolean) {
  const records: PreviewRecord[] = [];
  const rows: (readonly string[])[] = [];
  for (const record of sample.records) {
    const read =
      'text' in record
        ? readCsvRecord(record.text, delimiter)
        : { ok: false as const, problem: record.problem };
    if (read.ok) rows.push(read.cells);
    else records.push({ line: record.line, problem: read.problem });
  }
  const header = hasHeader ? rows.shift() : undefined;
  const width = header?.length ?? rows[0]?.length ?? 0;
  if (width > MAX_CSV_FIELDS) {
    throw new TransferFileError(`The file has ${width} columns, more than ${MAX_CSV_FIELDS}.`);
  }
  const columns = Array.from({ length: width }, (_, at): CsvColumn => {
    const type = guessCsvType(rows.flatMap(cells => cells[at] ?? []));
    return { name: header?.[at].trim() ?? `field${at + 1}`, type };
  });
  const hasGuards = rows.some(cells => cells.some(hasFormulaGuard));
  const shown = rows
    .slice(0, SHOWN_RECORDS)
    .map(cells => cells.map(cell => clipText(cell, SHOWN_CELL)));
  return { records, fields: [], csv: { delimiter, hasHeader, hasGuards, columns, rows: shown } };
}

export async function runPreviewJob(
  request: MongoImportPreviewRequest
): Promise<MongoImportPreview> {
  const file = await openFile(request.filePath);
  const { totalBytes } = file;
  try {
    // A copy: the file reads its next chunk into the same buffer.
    const head = (await file.read()).slice();
    assertText(head);
    const format = request.format ?? detectFormat(head);
    const delimiter = request.delimiter ?? (format === 'csv' ? detectDelimiter(head) : ',');
    const shape: FileShape = format === 'csv' ? { kind: format, delimiter } : { kind: format };
    const sample = await readSample(file, shape, head);
    const isEmpty = sample.records.length === 0 && !sample.problem && format !== 'array';
    const problem = isEmpty ? 'The file is empty.' : sample.problem;
    const preview =
      format === 'csv'
        ? csvPreview(sample, delimiter, request.hasHeader ?? true)
        : documentsPreview(sample, format);
    return { totalBytes, format, ...preview, ...(problem !== undefined && { problem }) };
  } finally {
    await file.close();
  }
}
