import type { HttpExample } from '../collection.types';

/** One request of a collection as the mock server answers it. The texts are templates: `{{name}}` stands for any text. */
export interface MockRoute {
  requestId: string;
  method: string;
  /** Starts with `/`, and has neither the origin nor the query. */
  path: string;
  /** Not encoded. It decides between routes of the same path. A request without these is answered too. */
  query: MockParameter[];
  /** At least one, each with a status that can be served. */
  examples: MockExample[];
  /** The example to answer with. Without it, or when it is gone, the first one. */
  exampleId?: string;
}

export interface MockParameter {
  name: string;
  value: string;
}

export type MockExample = Pick<HttpExample, 'id' | 'name' | 'status' | 'statusText' | 'body'> & {
  headers: MockParameter[];
};

/** What a running server can be given anew. */
export interface MockSettings {
  routes: MockRoute[];
  delayMs: number;
  /** Pages of any origin may read what it answers. */
  allowsWebPages: boolean;
}

export interface MockStart extends MockSettings {
  collectionId: string;
  /** Any free one, when absent. */
  port?: number;
}

/** A request the server got: never its headers, its body or the values of its query. */
export interface MockLogEntry {
  /** Counts up. */
  id: number;
  /** Milliseconds since 1970. */
  at: number;
  method: string;
  path: string;
  /** Absent when nothing was answered. */
  status?: number;
  result: MockResult;
}

export type MockResult =
  | { kind: 'example'; name: string }
  | { kind: 'no-match' }
  /** A browser asked whether a page may send its request. */
  | { kind: 'preflight' }
  /** Its `Host` was not this server's. */
  | { kind: 'refused-host' }
  | { kind: 'too-large' }
  /** The connection ended before the answer. */
  | { kind: 'left' };

export type MockState =
  | { kind: 'off' }
  | { kind: 'starting' }
  | { kind: 'running'; port: number }
  /** It ended without being asked to. */
  | { kind: 'ended'; message: string };

export interface MockStatus {
  state: MockState;
  /** The last requests, the oldest first. */
  log: MockLogEntry[];
}

/** From main to the process. `serverId` is new for every start, so that nothing late is taken for another server's. */
export type MockCommand =
  | { type: 'start'; serverId: number; port?: number; settings: MockSettings }
  | { type: 'update'; serverId: number; settings: MockSettings }
  | { type: 'stop'; serverId: number };

export type MockMessage =
  | { type: 'started'; serverId: number; port: number }
  | { type: 'start-failed'; serverId: number; code?: string; message: string }
  | { type: 'requests'; serverId: number; entries: Omit<MockLogEntry, 'id'>[] }
  /** Its port is free again. `problem` says why, when nobody asked for it. */
  | { type: 'stopped'; serverId: number; problem?: string };
