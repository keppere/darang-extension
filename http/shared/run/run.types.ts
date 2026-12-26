import type {
  HttpCapture,
  HttpField,
  HttpScripts,
  HttpCheck,
  HttpRequestTemplate,
  HttpVariable
} from '../collection.types';
import type { HttpAsk, HttpCheckResult } from '../send.types';

/**
 * What the iterations of a run take their values from, whatever brought it. Each row is aligned to `columns`;
 * `undefined` is a row without that value.
 */
export interface RunRows {
  columns: string[];
  rows: (string | undefined)[][];
}

/** What asks a saved connection for the rows of a run. */
export interface DatabaseQuery {
  connectionId: string;
  database?: string;
  sql: string;
}

/** The data of a run as the window sees it. The rows are in main. */
export interface HttpRunData {
  dataId: string;
  /** They come from a database, and so from work that is there already: how many may come as a surprise. */
  isFromQuery?: boolean;
  /** What the rows are called: the name of their file. */
  name: string;
  columns: string[];
  rowCount: number;
  /** The first ones, long values cut. */
  firstRows: (string | undefined)[][];
}

export interface HttpRunRequest {
  id: string;
  name: string;
  /** The names of the folders it is in, from the outside in. */
  path: string[];
  /** Its `auth` is the one it uses, as in `HttpSendRequest`. */
  request: HttpRequestTemplate;
  checks?: HttpCheck[];
  captures?: HttpCapture[];
  scripts?: HttpScripts;
  /** Where it differs from the run's. */
  environment?: HttpRunEnvironment;
  values?: HttpField[];
}

export interface HttpRunEnvironment {
  id: string;
  name: string;
}

export interface HttpRunOptions {
  /** Without data. With it, there is one iteration per row. */
  iterations: number;
  /** Between two requests. */
  pauseMs: number;
  stopsAtFailure: boolean;
  /** Whether a status of 400 or more fails a request that has no checks. */
  failsOnErrorStatus: boolean;
}

/** Everything a run needs: later changes of the collection are not in it. */
export interface HttpRunStart {
  collectionId: string;
  folderId?: string;
  /** Of the collection, and of the folder. */
  name: string;
  folderName?: string;
  environmentId?: string;
  environmentName?: string;
  collectionVariables: HttpVariable[];
  requests: HttpRunRequest[];
  options: HttpRunOptions;
  dataId?: string;
  maxBodyBytes?: number;
}

export type HttpRunState =
  | 'running'
  | 'finished'
  /** At its first failure, as it was told to. */
  | 'stopped'
  | 'cancelled';

export interface HttpRunFailure {
  kind:
    /** Not sent, or no whole reply came. */
    | 'no-reply'
    | 'checks'
    /** The status says so, and there were no checks. */
    | 'status';
  message?: string;
  /** As it was sent, without credentials. */
  url?: string;
  /** The ones that failed. */
  checks?: HttpCheckResult[];
  /** A report holds details up to a limit. Later failures have only their kind. */
  isCut?: true;
  /** The reply can be read while the report is open. */
  hasReply?: true;
}

/** What became of one request of one iteration. It holds no secret. Most of a long run passed, so that takes little room. */
export interface HttpRunEntry {
  /** From 1. */
  iteration: number;
  /** A position in the run's requests. */
  request: number;
  status?: number;
  timeMs?: number;
  checksPassed?: number;
  checksFailed?: number;
  failure?: HttpRunFailure;
  /** Of values that were not captured. */
  notes?: string[];
}

export interface HttpRunTotals {
  planned: number;
  passed: number;
  failed: number;
  checksPassed: number;
  checksFailed: number;
}

/** A question of a run that waits. */
export interface HttpRunAsk extends HttpAsk {
  askId: number;
  /** Of the request that asks, where it is not the run's. */
  environmentName?: string;
}

/** A request of a run in its report. */
export type HttpRunRequestName = Pick<HttpRunRequest, 'id' | 'name' | 'path' | 'environment'> & {
  method: string;
};

/** What does not change while a run goes on. */
export interface HttpRunInfo {
  collectionId: string;
  folderId?: string;
  name: string;
  folderName?: string;
  environmentId?: string;
  environmentName?: string;
  requests: HttpRunRequestName[];
  iterations: number;
  /** Milliseconds since 1970. */
  startedAt: number;
}

/** A part of a report, from the entry that was asked for. */
export interface HttpRunPage {
  /** With the first part. */
  info?: HttpRunInfo;
  state: HttpRunState;
  /** The name of the environment that was deleted, where that is why it was cancelled. */
  deletedEnvironment?: string;
  endedAt?: number;
  totals: HttpRunTotals;
  ask?: HttpRunAsk;
  entries: HttpRunEntry[];
  hasMore: boolean;
}

export interface HttpRunAnswer {
  runId: string;
  askId: number;
  isAllowed: boolean;
  shouldRemember?: boolean;
}

export type HttpRunExportFormat = 'json' | 'junit';
