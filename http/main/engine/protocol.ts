import type { CookieSummary } from '@ext/http/shared/cookieJar';
import type { ConnectionOptions, SecretValue } from '@ext/http/shared/environment';
import type { PreparedRequest } from '@ext/http/shared/prepareRequest';
import type { HttpBodyPart, HttpSendOutcome } from '@ext/http/shared/send.types';

/** Everything one send needs. It holds secrets: it goes from main to the worker and nowhere else. */
export interface EngineRequest {
  request: PreparedRequest;
  connection: ConnectionOptions;
  allowedOrigins: readonly string[];
  /** The environment whose cookies it uses and changes. Without one, it has none. */
  cookieJarId?: string;
  /** To find them in what a server writes. */
  secrets: readonly SecretValue[];
  maxBodyBytes: number;
  /** For a reply that is a secret itself, such as a token: it never reaches the disk. */
  keepsBodyInMemory?: boolean;
  /** The `User-Agent` of a request that sets none. */
  userAgent: string;
}

/** What main asks of the worker and waits for. */
export interface EngineCalls {
  send: { params: { sendId: string; request: EngineRequest }; result: HttpSendOutcome };
  answer: { params: { sendId: string; isAllowed: boolean }; result: HttpSendOutcome };
  read: { params: { replyId: string; start: number; length: number }; result: HttpBodyPart };
  'read-bytes': { params: { replyId: string; maxBytes: number }; result: Uint8Array };
  /** A whole reply with its secrets, for main alone. The caller limited its size when it sent the request. */
  'read-raw': { params: { replyId: string }; result: Uint8Array };
  copy: { params: { replyId: string; destination: string }; result: void };
  cookies: { params: { jarId: string }; result: CookieSummary[] };
  /** `undefined` when the cookie is gone. */
  'cookie-value': { params: { jarId: string; cookieId: string }; result: string | undefined };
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
  | { type: 'discard'; replyIds: string[] }
  /** One cookie of a jar, or all of them. */
  | { type: 'forget-cookies'; jarId: string; cookieId?: string };

/** worker → main, one for each call. */
export type EngineAnswer =
  | { id: number; ok: true; result: EngineCalls[keyof EngineCalls]['result'] }
  | { id: number; ok: false; message: string };
