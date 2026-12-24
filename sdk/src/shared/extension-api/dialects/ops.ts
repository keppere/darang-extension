// ──────────────────────────────────────────────
// Dialect operations: calls a dialect pack makes on its own connections beyond the generic `DatabaseAdapter`
// methods. A pack declares each op by declaration merging, from its `shared/` code:
//
//   declare module '@host/shared/dialects/ops' {
//     interface DialectOps {
//       'sample.listThings': { req: { database: string }; res: string[] };
//     }
//   }
//
// Its main half calls `ctx.dialects.callOp(connectionId, 'sample.listThings', req)`; its worker entry runs the op
// (`defineWorkerExtension({ ops })`). An op name starts with the pack's own prefix so two packs never merge the same key.
// ──────────────────────────────────────────────

/** Every op a pack declared (by declaration merging): its request and its result, both structured-cloneable. */
export interface DialectOps {}

export type DialectOpName = keyof DialectOps & string;

export type DialectOpRequest<K extends DialectOpName> = DialectOps[K] extends { req: infer R }
  ? R
  : never;

export type DialectOpResult<K extends DialectOpName> = DialectOps[K] extends { res: infer R }
  ? R
  : never;

export interface DialectOpCallOptions {
  /** Aborting it cancels the op in the worker; the call then rejects with code `ECANCEL`. */
  signal?: AbortSignal;
}

/** The error code of a write op refused because the connection is read-only. */
export const DIALECT_OP_READ_ONLY_CODE = 'EREADONLY';

/** The error code of a cancelled op (the same one a cancelled query carries). */
export const DIALECT_OP_CANCELLED_CODE = 'ECANCEL';

/** The error code when a stream open names a port event not listed in the pack's `manifest.ipc.portEvents`. */
export const DIALECT_STREAM_PORT_NOT_LISTED_CODE = 'EPORTNOTLISTED';

// ──────────────────────────────────────────────
// Dialect streams: long-lived worker → window streams carried over a `MessageChannelMain` so data never crosses
// the main process. A pack declares each stream op by declaration merging, from its `shared/` code:
//
//   declare module '@host/shared/dialects/ops' {
//     interface DialectStreams {
//       'sample.events': { req: { database: number }; item: SampleEvent };
//     }
//   }
//
// Its main half opens one with `ctx.dialects.openStream(connectionId, 'sample.events', req, { owner, portEvent, requestId })`;
// its worker entry handles it under `defineWorkerExtension({ streams })`.
// ──────────────────────────────────────────────

/** Every stream op a pack declared (by declaration merging): its request and item type, both structured-cloneable. */
export interface DialectStreams {}

export type DialectStreamName = keyof DialectStreams & string;

export type DialectStreamRequest<K extends DialectStreamName> = DialectStreams[K] extends {
  req: infer R;
}
  ? R
  : never;

export type DialectStreamItem<K extends DialectStreamName> = DialectStreams[K] extends {
  item: infer I;
}
  ? I
  : never;

/** One batch of items sent from the DB worker to a window over a dialect stream's MessagePort. */
export interface DialectStreamBatchMessage<T = unknown> {
  readonly kind: 'batch';
  readonly seq: number;
  readonly items: readonly T[];
  readonly dropped: number;
}

/** Final message sent from the DB worker before closing a dialect stream port. */
export interface DialectStreamEndMessage {
  readonly kind: 'end';
  readonly error?: string;
  readonly errorCode?: string;
}

export type DialectStreamMessage<T = unknown> =
  DialectStreamBatchMessage<T> | DialectStreamEndMessage;

/** Flow-control acknowledgement sent from the window back to the DB worker over the stream port. */
export interface DialectStreamAckMessage {
  readonly kind: 'ack';
  readonly seq: number;
}

/** Payload posted to the window alongside the transferred MessagePort on the pack's `portEvent`. */
export interface DialectStreamPortHandoff {
  readonly requestId: string;
  readonly streamId: string;
}

/** Returned by `ctx.dialects.openStream` once the worker has started the stream and the window has its port. */
export interface DialectStreamOpenResult {
  readonly streamId: string;
}

// ──────────────────────────────────────────────
// Dialect jobs: long work on a file and a connection (an import or export in the pack's own format). It runs in the
// host's job worker, with progress, warnings and Stop like every other job. A pack declares each by declaration merging,
// from its `shared/` code:
//
//   declare module '@host/shared/dialects/ops' {
//     interface DialectJobs {
//       'sample.export': { req: SampleExport; res: SampleReport; progress: SampleProgress };
//     }
//   }
//
// Its main half implements it in `DialectMain.jobs` and starts it with
// `ctx.dialects.startJob(connectionId, 'sample.export', req, { owner })`; the window follows it with `runDialectJob`
// (`@host/renderer/jobs`).
// ──────────────────────────────────────────────

/** Every job a pack declared (by declaration merging): its request, result and progress, all structured-cloneable. */
export interface DialectJobs {}

export type DialectJobName = keyof DialectJobs & string;

export type DialectJobRequest<K extends DialectJobName> = DialectJobs[K] extends { req: infer R }
  ? R
  : never;

export type DialectJobResult<K extends DialectJobName> = DialectJobs[K] extends { res: infer R }
  ? R
  : never;

export type DialectJobProgress<K extends DialectJobName> = DialectJobs[K] extends {
  progress: infer P;
}
  ? P
  : never;

/** What a running job has besides its request. */
export interface DialectJobContext<P = unknown> {
  /** Runs one of the pack's ops on the job's connection. Aborting `options.signal` cancels that op, not the job. */
  callOp<K extends DialectOpName>(
    op: K,
    req: DialectOpRequest<K>,
    options?: DialectOpCallOptions
  ): Promise<DialectOpResult<K>>;
  /** Aborted by Stop. A job that returns a result all the same counts as done, so it can say how far it came. */
  readonly signal: AbortSignal;
  onProgress(progress: P): void;
  onWarning(message: string): void;
}

export interface DialectJob<Req, Res, P> {
  run(req: Req, ctx: DialectJobContext<P>): Promise<Res>;
}

/** The jobs of a pack's main half, by name. */
export type DialectJobTable = {
  readonly [K in DialectJobName]?: DialectJob<
    DialectJobRequest<K>,
    DialectJobResult<K>,
    DialectJobProgress<K>
  >;
};
