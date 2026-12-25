import type { ConnectionOptions, SecretValue } from '@ext/http/shared/environment';
import type { PreparedRequest } from '@ext/http/shared/prepareRequest';
import type { HttpBodyPart, HttpSendOutcome } from '@ext/http/shared/send.types';

/** Everything one send needs. It holds secrets: it goes from main to the worker and nowhere else. */
export interface EngineRequest {
  request: PreparedRequest;
  connection: ConnectionOptions;
  allowedOrigins: readonly string[];
  /** To find them in what a server writes. */
  secrets: readonly SecretValue[];
  maxBodyBytes: number;
  /** The `User-Agent` of a request that sets none. */
  userAgent: string;
}

/** What main asks of the worker and waits for. */
export interface EngineCalls {
  send: { params: { sendId: string; request: EngineRequest }; result: HttpSendOutcome };
  answer: { params: { sendId: string; isAllowed: boolean }; result: HttpSendOutcome };
  read: { params: { replyId: string; start: number; length: number }; result: HttpBodyPart };
  'read-bytes': { params: { replyId: string; maxBytes: number }; result: Uint8Array };
  copy: { params: { replyId: string; destination: string }; result: void };
}

export type EngineCall = {
  [M in keyof EngineCalls]: {
    type: 'call';
    id: number;
    method: M;
    params: EngineCalls[M]['params'];
  };
}[keyof EngineCalls];

/** main → worker. `start` comes first. */
export type EngineCommand =
  | { type: 'start'; bodyFolder: string }
  | EngineCall
  | { type: 'cancel'; sendId: string }
  | { type: 'discard'; replyIds: string[] };

/** worker → main, one for each call. */
export type EngineAnswer =
  | { id: number; ok: true; result: EngineCalls[keyof EngineCalls]['result'] }
  | { id: number; ok: false; message: string };
