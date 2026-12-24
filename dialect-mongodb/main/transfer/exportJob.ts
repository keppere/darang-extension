// ──────────────────────────────────────────────
// exportJob.ts: writes a query's documents to a file, in the host's job worker. The file grows under a temporary name next
// to the target and gets its own name only when it is whole, so a stopped or failed export leaves nothing behind and an
// older file of that name stays as it was.
// ──────────────────────────────────────────────

import { randomBytes } from 'node:crypto';
import { open, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DialectJobContext } from '@host/shared/dialects';
import { escapeCsvCell } from '@host/main/dialects';
import { log as rootLog } from '@host/main/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { ESCAPE_KEY, readEjson, readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import { csvCellText, fieldAt } from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import { writeRelaxedEjson } from '@ext/dialect-mongodb/shared/transfer/fileEjson';
import type {
  MongoExportFormat,
  MongoExportProgress,
  MongoExportRequest,
  MongoExportResult
} from '@ext/dialect-mongodb/shared/transfer/ops';

const log = rootLog.child('mongodb-export');
const PROGRESS_INTERVAL_MS = 200;
/** Where field names were escaped; inside a text its quotes would have backslashes. */
const ESCAPED_OBJECT = `{"${ESCAPE_KEY}"`;

interface DocumentText {
  readonly start: string;
  /** One document, given as canonical EJSON. */
  of(documentEjson: string, isFirst: boolean): string;
  readonly end: string;
}

function csvLine(cells: readonly string[], delimiter: string): string {
  // One empty cell alone would be a blank line, which readers skip.
  if (cells.length === 1 && cells[0] === '') return '""\r\n';
  return `${cells.map(cell => escapeCsvCell(cell, delimiter)).join(delimiter)}\r\n`;
}

function documentText(format: MongoExportFormat): DocumentText {
  if (format.kind === 'csv') {
    const { fields, delimiter, hasHeader } = format;
    return {
      start: hasHeader ? csvLine(fields, delimiter) : '',
      of: ejson => {
        const document = readEjsonObject(ejson);
        return csvLine(
          fields.map(field => csvCellText(fieldAt(document, field))),
          delimiter
        );
      },
      end: ''
    };
  }
  const { kind, isRelaxed } = format;
  const text = (ejson: string) => (isRelaxed ? writeRelaxedEjson(readEjson(ejson)) : ejson);
  if (kind === 'lines') return { start: '', of: ejson => `${text(ejson)}\n`, end: '' };
  return {
    start: '[',
    of: (ejson, isFirst) => `${isFirst ? '\n' : ',\n'}${text(ejson)}`,
    end: '\n]\n'
  };
}

/** `FileHandle.write` may write less than it was given; `writeFile` on a handle goes on from where it is. */
async function append(file: FileHandle, text: string): Promise<number> {
  const bytes = Buffer.from(text, 'utf8');
  await file.writeFile(bytes);
  return bytes.byteLength;
}

export async function runExportJob(
  request: MongoExportRequest,
  ctx: DialectJobContext<MongoExportProgress>
): Promise<MongoExportResult> {
  const { filePath, format, database, collection, source } = request;
  const partial = join(
    dirname(filePath),
    `.${basename(filePath)}.${randomBytes(4).toString('hex')}.partial`
  );
  const done = { documents: 0, bytes: 0 };
  let exportId: string | undefined;
  let file: FileHandle | undefined;
  try {
    ({ exportId } = await ctx.callOp('mongo.exportOpen', { database, collection, source }));
    file = await open(partial, 'wx');
    const escaped = await writeDocuments(ctx, exportId, documentText(format), file, done);
    ctx.signal.throwIfAborted();
    // On the disk before it takes the place of another file.
    await file.sync();
    await file.close();
    file = undefined;
    ctx.signal.throwIfAborted();
    await rename(partial, filePath);
    if (escaped > 0 && format.kind !== 'csv') warnOfEscapes(ctx, escaped);
    return { outcome: 'finished', ...done };
  } catch (err) {
    if (file) await bestEffort(file.close(), 'close an unfinished export', log);
    await bestEffort(rm(partial, { force: true }), 'delete an unfinished export', log);
    if (ctx.signal.aborted) return { outcome: 'stopped', ...done };
    return { outcome: 'failed', message: errorMessage(err), ...done };
  } finally {
    if (exportId !== undefined) {
      await bestEffort(ctx.callOp('mongo.exportClose', { exportId }), 'close an export', log);
    }
  }
}

function warnOfEscapes(ctx: DialectJobContext<MongoExportProgress>, count: number): void {
  const documents = count === 1 ? 'document has' : 'documents have';
  ctx.onWarning(
    `${count} ${documents} field names that Extended JSON reserves, such as $oid. They are written in a form that Darang can import again, but that other tools do not know.`
  );
}

/** Resolves with the number of documents with escaped field names. */
async function writeDocuments(
  ctx: DialectJobContext<MongoExportProgress>,
  exportId: string,
  text: DocumentText,
  file: FileHandle,
  done: { documents: number; bytes: number }
): Promise<number> {
  let escaped = 0;
  done.bytes += await append(file, text.start);
  let lastReport = 0;
  let isLast = false;
  while (!isLast) {
    const batch = await ctx.callOp('mongo.exportNext', { exportId }, { signal: ctx.signal });
    const parts = batch.documentEjsons.map((ejson, at) =>
      text.of(ejson, done.documents === 0 && at === 0)
    );
    done.bytes += await append(file, parts.join(''));
    done.documents += parts.length;
    escaped += batch.documentEjsons.filter(ejson => ejson.includes(ESCAPED_OBJECT)).length;
    ({ isLast } = batch);
    if (Date.now() - lastReport >= PROGRESS_INTERVAL_MS) {
      lastReport = Date.now();
      ctx.onProgress({ ...done });
    }
  }
  done.bytes += await append(file, text.end);
  return escaped;
}
