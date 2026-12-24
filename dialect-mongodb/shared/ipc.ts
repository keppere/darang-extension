import type { DialectOps } from '@host/shared/dialects/ops';
import type { MongoOpId } from './ops';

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

declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    /** The result is the op's own; `renderer/mongo.api.ts` gives it its type. */
    'mongodb:call': { req: MongoCallRequest; res: DialectOps[MongoOpId]['res'] };
    'mongodb:cancel': { req: MongoCancelRequest; res: void };
  }
}
