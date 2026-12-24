import type { DialectStreamOpenResult } from '@host/shared/dialects';
import type { DialectJobs, DialectOps } from '@host/shared/dialects/ops';
import type { MongoChangesRequest } from './changes';
import type { MongoOpId } from './ops';
import type { MongoJobId } from './transfer/ops';

/** One op on an open connection. `requestId` is what `mongodb:cancel` stops it by. */
export type MongoCallRequest = {
  [Op in MongoOpId]: {
    connectionId: string;
    requestId?: string;
    op: Op;
    req: DialectOps[Op]['req'];
  };
}[MongoOpId];

export interface MongoCancelRequest {
  connectionId: string;
  requestId: string;
}

export interface MongoOpenChangesRequest extends MongoCancelRequest {
  readonly req: MongoChangesRequest;
}

export type MongoStartJobRequest = {
  [Job in MongoJobId]: { connectionId: string; job: Job; req: DialectJobs[Job]['req'] };
}[MongoJobId];

declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    /** The result is the op's own; `renderer/mongo.api.ts` gives it its type. */
    'mongodb:call': { req: MongoCallRequest; res: DialectOps[MongoOpId]['res'] };
    'mongodb:cancel': { req: MongoCancelRequest; res: void };
    /** The stream's port comes on `mongodb:changes-port`, under the same `requestId`. */
    'mongodb:changes-open': { req: MongoOpenChangesRequest; res: DialectStreamOpenResult };
    'mongodb:changes-close': { req: DialectStreamOpenResult; res: void };
    /** Answers when the job has started; `runDialectJob` (`@host/renderer/jobs`) follows it. */
    'mongodb:start-job': { req: MongoStartJobRequest; res: { jobId: string } };
  }
}
