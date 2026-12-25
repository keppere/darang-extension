// ──────────────────────────────────────────────
// importJob.ts: writes the documents of a file into a collection, in the host's job worker. One batch is on its way at a
// time. A document is counted as written only when the server said so, and no batch is ever sent twice.
// ──────────────────────────────────────────────

import type { DialectJobContext } from '@host/shared/dialects';
import { DIALECT_OP_READ_ONLY_CODE } from '@host/shared/dialects';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { csvColumnsProblem } from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import { readImportDocument } from '@ext/dialect-mongodb/shared/transfer/importDocument';
import {
  MAX_LISTED_REJECTIONS,
  type MongoImportBatchResult,
  type MongoImportProgress,
  type MongoImportRequest,
  type MongoImportResult,
  type RejectedDocument
} from '@ext/dialect-mongodb/shared/transfer/ops';
import type { FileRecord } from '@ext/dialect-mongodb/shared/transfer/recordSplitter';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';
import { openFile, recordChunks, type OpenFile } from './fileRecords';

export const BATCH_DOCUMENTS = 1_000;
const BATCH_CHARACTERS = 8 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 200;
const MAX_REASON_LENGTH = 1_000;
/** How long Stop lets the batch on its way finish, so that it can still be counted. */
const STOP_GRACE_MS = 1_000;
/** The worker refused the batch before it sent anything. */
const REFUSED_CODES: ReadonlySet<unknown> = new Set([
  DIALECT_OP_READ_ONLY_CODE,
  'MONGO_REFUSED',
  'MONGO_READ_ONLY'
]);

type ImportContext = DialectJobContext<MongoImportProgress>;

interface BatchDocument {
  readonly line: number;
  readonly place: number;
  readonly ejson: string;
}

/** Ends the import. What was counted until then stays. */
class ImportEnd extends Error {}

/** The server fills an empty timestamp at the top of a document with its own clock, so it does not stay as it was. */
function getsServerClock(document: MongoObject): boolean {
  return document.entries.some(
    ([, value]) => value.kind === 'timestamp' && value.seconds === 0 && value.increment === 0
  );
}

class ImportRun {
  private batch: BatchDocument[] = [];
  private batchCharacters = 0;
  private readonly rejections: RejectedDocument[] = [];
  private written = 0;
  private skipped = 0;
  private rejected = 0;
  private unconfirmed = 0;
  private unconfirmedLines: { from: number; to: number } | undefined;
  private withServerClock = 0;
  /** Records read so far. */
  private place = 0;
  private readonly warnings: string[] = [];
  private isHeaderDue: boolean;
  private bytesRead = 0;
  private lastReport = 0;

  constructor(
    private readonly request: MongoImportRequest,
    private readonly ctx: ImportContext,
    private readonly totalBytes: number
  ) {
    this.isHeaderDue = request.layout.kind === 'csv' && request.layout.hasHeader;
  }

  async readAll(file: OpenFile): Promise<void> {
    // From here on documents may be written: the window tells by it, should this process end without a result.
    this.report();
    for await (const { records, bytesRead, failure } of recordChunks(file, this.request.layout)) {
      this.bytesRead = bytesRead;
      for (const record of records) await this.take(record);
      this.report();
      if (failure) {
        // What came before the break is good.
        await this.flush();
        throw new ImportEnd(failure.message);
      }
    }
    await this.flush();
    if (this.place > 0) return;
    if (this.request.layout.kind !== 'array') throw new ImportEnd('The file is empty.');
    this.warnings.push(
      `The array has no documents.${this.request.isNewCollection ? ' The collection was not created.' : ''}`
    );
  }

  result(outcome: MongoImportResult['outcome'], message?: string): MongoImportResult {
    if (this.withServerClock > 0) {
      const count = this.withServerClock;
      this.warnings.push(
        `${count} ${count === 1 ? 'document has' : 'documents have'} an empty timestamp, which the server replaces with the current time.`
      );
    }
    return {
      outcome,
      ...(message !== undefined && { message }),
      ...this.counts(),
      // The server's answers for a batch come after what was wrong in the file itself.
      rejections: [...this.rejections].sort(
        (a, b) => a.line - b.line || (a.place ?? 0) - (b.place ?? 0)
      ),
      ...(this.unconfirmedLines && { unconfirmedLines: this.unconfirmedLines }),
      ...(this.warnings.length > 0 && { warnings: this.warnings })
    };
  }

  private counts() {
    const { written, skipped, rejected, unconfirmed } = this;
    return { written, skipped, rejected, unconfirmed };
  }

  private report(): void {
    if (Date.now() - this.lastReport < PROGRESS_INTERVAL_MS) return;
    this.lastReport = Date.now();
    const { bytesRead, totalBytes } = this;
    this.ctx.onProgress({ ...this.counts(), bytesRead, totalBytes });
  }

  private async take(record: FileRecord): Promise<void> {
    this.place++;
    if (this.isHeaderDue) {
      this.isHeaderDue = false;
      return;
    }
    const read = readImportDocument(record, this.request.layout);
    if (!read.ok) {
      this.reject({ line: read.line, place: this.place }, read.reason);
      return;
    }
    if (getsServerClock(read.document)) this.withServerClock++;
    const ejson = writeEjson(read.document);
    if (this.batchCharacters + ejson.length > BATCH_CHARACTERS) await this.flush();
    this.batch.push({ line: read.line, place: this.place, ejson });
    this.batchCharacters += ejson.length;
    if (this.batch.length >= BATCH_DOCUMENTS) await this.flush();
  }

  private reject({ line, place }: Omit<BatchDocument, 'ejson'>, reason: string): void {
    this.rejected++;
    if (this.rejections.length < MAX_LISTED_REJECTIONS) {
      this.rejections.push({
        line,
        ...(this.request.layout.kind === 'array' && { place }),
        reason: clipText(reason, MAX_REASON_LENGTH)
      });
    }
  }

  private async flush(): Promise<void> {
    this.ctx.signal.throwIfAborted();
    const { batch } = this;
    if (batch.length === 0) return;
    this.batch = [];
    this.batchCharacters = 0;
    let result: MongoImportBatchResult;
    try {
      result = await this.send(batch);
    } catch (err) {
      if (REFUSED_CODES.has(errorCode(err))) throw err;
      this.leaveUnconfirmed(batch);
      throw new ImportEnd(errorMessage(err));
    }
    this.written += result.written;
    this.skipped += result.skipped;
    for (const { at, kind, message } of result.problems) {
      if (kind === 'rejected') this.reject(batch[at], message);
    }
    const unsure = result.problems.filter(({ kind }) => kind === 'unconfirmed');
    if (unsure.length > 0) {
      this.leaveUnconfirmed(unsure.map(({ at }) => batch[at]));
      throw new ImportEnd(unsure[0].message);
    }
    this.report();
  }

  private leaveUnconfirmed(documents: readonly BatchDocument[]): void {
    this.unconfirmed += documents.length;
    this.unconfirmedLines = {
      from: documents[0].line,
      to: documents[documents.length - 1].line
    };
  }

  /** Stop gives the batch a moment to finish, then ends it on the server. */
  private async send(batch: readonly BatchDocument[]): Promise<MongoImportBatchResult> {
    const { database, collection, existingIds } = this.request;
    const op = new AbortController();
    let grace: ReturnType<typeof setTimeout> | undefined;
    const onStop = () => {
      grace = setTimeout(() => op.abort(), STOP_GRACE_MS);
    };
    this.ctx.signal.addEventListener('abort', onStop, { once: true });
    try {
      return await this.ctx.callOp(
        'mongo.importBatch',
        { database, collection, existingIds, documentEjsons: batch.map(({ ejson }) => ejson) },
        { signal: op.signal }
      );
    } finally {
      clearTimeout(grace);
      this.ctx.signal.removeEventListener('abort', onStop);
    }
  }
}

export async function runImportJob(
  request: MongoImportRequest,
  ctx: ImportContext
): Promise<MongoImportResult> {
  const { database, collection, existingIds, isNewCollection, layout } = request;
  const problem = layout.kind === 'csv' ? csvColumnsProblem(layout.columns) : undefined;
  if (problem) throw new Error(problem);
  await ctx.callOp(
    'mongo.importCheck',
    { database, collection, existingIds, isNewCollection },
    { signal: ctx.signal }
  );
  const file = await openFile(request.filePath);
  const run = new ImportRun(request, ctx, file.totalBytes);
  try {
    await run.readAll(file);
    return run.result('finished');
  } catch (err) {
    if (ctx.signal.aborted) return run.result('stopped');
    return run.result('failed', errorMessage(err));
  } finally {
    await file.close();
  }
}
