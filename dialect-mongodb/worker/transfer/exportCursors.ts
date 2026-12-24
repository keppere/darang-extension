// ──────────────────────────────────────────────
// exportCursors.ts: the documents of an export, batch by batch. One server cursor stays open between the calls, in one
// stoppable run, so an export is a single query with a single plan and Stop ends it on the server.
//
// Nothing is read ahead: a batch is fetched when it is asked for, so a slow disk never fills this process.
// ──────────────────────────────────────────────

import { randomUUID } from 'node:crypto';
import type { AbstractCursor, MongoClient } from 'mongodb';
import { sleep } from '@shared/utils/async';
import { readEjson, readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { mongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoExportBatch, MongoExportQuery } from '@ext/dialect-mongodb/shared/transfer/ops';
import type { MongoAdapter } from '../MongoAdapter';
import { readBson } from '../bsonReader';
import { collationOption, toBsonDocument } from '../bsonWriter';
import { sortArgument } from '../mongoArguments';
import type { MongoRun } from '../mongoRuns';

export const EXPORT_BATCH_DOCUMENTS = 1_000;
const EXPORT_BATCH_BYTES = 4 * 1024 * 1024;
const SAMPLE_DOCUMENTS = 100;

export interface ExportTiming {
  /** A cursor nobody asks for that long is closed: the job died. */
  readonly idleMs: number;
  /** How often a waiting run looks whether the connection is closing. */
  readonly pollMs: number;
}

const EXPORT_TIMING: ExportTiming = { idleMs: 2 * 60_000, pollMs: 500 };

// ── The query ──

/** `options` in the order a command lists them, without the absent ones. */
function optionsObject(options: Record<string, MongoObject | undefined>): MongoObject {
  return mongoObject(
    Object.entries(options).flatMap(([name, value]) => (value ? [[name, value] as const] : []))
  );
}

function assertExportable(adapter: MongoAdapter, command: MongoCommand): void {
  const verdict = guardMongoCommand(command);
  if (verdict.access === 'write') {
    throw mongoError(
      'MONGO_REFUSED',
      'An export only reads. Take the stage that writes ($out or $merge) out of the pipeline.'
    );
  }
  if (adapter.isReadOnly && verdict.readOnlyRefusal) {
    throw mongoError('MONGO_READ_ONLY', verdict.readOnlyRefusal);
  }
}

type OpenCursor = (client: MongoClient, run: MongoRun, batchSize: number) => AbstractCursor;

/** Checks the query before anything is sent. */
function plannedCursor(adapter: MongoAdapter, query: MongoExportQuery): OpenCursor {
  const { database, collection, source } = query;
  const options = (run: MongoRun, batchSize: number) => ({
    ...run.options(),
    raw: true,
    batchSize,
    allowDiskUse: true
  });
  if (source.kind === 'aggregate') {
    const pipeline = readEjson(source.pipelineEjson);
    if (pipeline.kind !== 'array')
      throw mongoError('MONGO_REFUSED', 'A pipeline is a list of stages.');
    assertExportable(adapter, { kind: 'aggregate', collection, pipeline, options: mongoObject() });
    const stages = pipeline.items.map(stage => {
      if (stage.kind !== 'object') throw mongoError('MONGO_REFUSED', 'Each stage is a document.');
      return toBsonDocument(stage);
    });
    return (client, run, batchSize) =>
      client.db(database).collection(collection).aggregate(stages, options(run, batchSize));
  }
  const read = (ejson: string | undefined) =>
    ejson === undefined ? undefined : readEjsonObject(ejson);
  const filter = read(source.filterEjson) ?? mongoObject();
  const projection = read(source.projectionEjson);
  const sort = read(source.sortEjson);
  const collation = read(source.collationEjson);
  assertExportable(adapter, {
    kind: 'find',
    collection,
    filter,
    options: optionsObject({ projection, sort, collation })
  });
  return (client, run, batchSize) =>
    client
      .db(database)
      .collection(collection)
      .find(toBsonDocument(filter), {
        ...options(run, batchSize),
        // Only a sort needs the disk, and servers before 4.4 refuse the option.
        allowDiskUse: sort ? true : undefined,
        ...(projection ? { projection: toBsonDocument(projection) } : {}),
        ...(sort ? { sort: sortArgument(sort) } : {}),
        ...(collation ? { collation: collationOption(collation) } : {})
      });
}

export async function exportSample(
  adapter: MongoAdapter,
  query: MongoExportQuery,
  signal?: AbortSignal
): Promise<{ documentEjsons: readonly string[] }> {
  const open = plannedCursor(adapter, query);
  return adapter.runStoppable(
    async (client, run) => {
      const { documentEjsons } = await readBatch(
        open(client, run, SAMPLE_DOCUMENTS),
        SAMPLE_DOCUMENTS
      );
      return { documentEjsons };
    },
    { signal }
  );
}

async function readBatch(cursor: AbstractCursor, maxDocuments: number): Promise<MongoExportBatch> {
  const documentEjsons: string[] = [];
  let bytes = 0;
  while (documentEjsons.length < maxDocuments && bytes < EXPORT_BATCH_BYTES) {
    const raw = (await cursor.next()) as Uint8Array | null;
    if (!raw) return { documentEjsons, isLast: true };
    documentEjsons.push(writeEjson(readBson(raw)));
    bytes += raw.byteLength;
  }
  return { documentEjsons, isLast: false };
}

// ── Open exports ──

interface BatchRequest {
  resolve(batch: MongoExportBatch): void;
  reject(reason: unknown): void;
}

class OpenExport {
  private readonly stopper = new AbortController();
  private request: BatchRequest | undefined;
  private wake: (() => void) | undefined;
  private isClosed = false;
  /** Why no batch can come any more. */
  private failure: unknown;
  private readonly over: Promise<void>;

  constructor(
    adapter: MongoAdapter,
    open: OpenCursor,
    private readonly timing: ExportTiming,
    onOver: () => void
  ) {
    const serving = adapter.runStoppable((client, run) => this.serve(client, run, open), {
      signal: this.stopper.signal,
      maxTimeMs: 0
    });
    this.over = serving
      .then(
        () => mongoError('MONGO_REFUSED', 'This export was closed.'),
        (err: unknown) => err
      )
      .then(reason => {
        this.failure = reason;
        this.request?.reject(reason);
        this.request = undefined;
        onOver();
      });
  }

  async next(signal: AbortSignal | undefined): Promise<MongoExportBatch> {
    if (this.failure) throw this.failure;
    if (this.request) throw mongoError('MONGO_REFUSED', 'A batch of this export is on its way.');
    const stop = () => this.stopper.abort();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    try {
      return await new Promise<MongoExportBatch>((resolve, reject) => {
        this.request = { resolve, reject };
        this.wake?.();
      });
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  async close(): Promise<void> {
    this.isClosed = true;
    this.wake?.();
    // A batch still on its way would keep the cursor open.
    if (this.request) this.stopper.abort();
    await this.over;
  }

  private async serve(client: MongoClient, run: MongoRun, open: OpenCursor): Promise<void> {
    const cursor = open(client, run, EXPORT_BATCH_DOCUMENTS);
    try {
      while (await this.isAsked(run)) {
        const batch = await readBatch(cursor, EXPORT_BATCH_DOCUMENTS);
        this.request?.resolve(batch);
        this.request = undefined;
        if (batch.isLast) return;
      }
    } finally {
      await cursor.close();
    }
  }

  /** Waits for the next request. False when there will be none. */
  private async isAsked(run: MongoRun): Promise<boolean> {
    const deadline = Date.now() + this.timing.idleMs;
    while (!this.request) {
      if (this.isClosed || Date.now() >= deadline) return false;
      // Throws when the run is stopped or the connection closes, which wakes nobody.
      run.options();
      const timer = new AbortController();
      const woken = new Promise<void>(resolve => {
        this.wake = resolve;
      });
      await Promise.race([woken, sleep(this.timing.pollMs, timer.signal).catch(() => {})]);
      timer.abort();
      this.wake = undefined;
    }
    return true;
  }
}

/** By the connection's adapter, so that nothing outlives it. */
const openExports = new WeakMap<MongoAdapter, Map<string, OpenExport>>();

function exportsOf(adapter: MongoAdapter): Map<string, OpenExport> {
  let known = openExports.get(adapter);
  if (!known) openExports.set(adapter, (known = new Map()));
  return known;
}

export function openExport(
  adapter: MongoAdapter,
  query: MongoExportQuery,
  timing: ExportTiming = EXPORT_TIMING
): { exportId: string } {
  const known = exportsOf(adapter);
  const exportId = randomUUID();
  const open = plannedCursor(adapter, query);
  known.set(exportId, new OpenExport(adapter, open, timing, () => known.delete(exportId)));
  return { exportId };
}

export async function nextExportBatch(
  adapter: MongoAdapter,
  { exportId }: { exportId: string },
  signal?: AbortSignal
): Promise<MongoExportBatch> {
  const found = exportsOf(adapter).get(exportId);
  if (!found) throw mongoError('MONGO_REFUSED', 'This export was closed.');
  return found.next(signal);
}

export async function closeExport(
  adapter: MongoAdapter,
  { exportId }: { exportId: string }
): Promise<void> {
  await exportsOf(adapter).get(exportId)?.close();
}
