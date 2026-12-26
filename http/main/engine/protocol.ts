import type { BodyIndexStep, BodySearchStep } from '@ext/http/shared/bodyRows';
import type { PreparedCapture, PreparedCheck } from '@ext/http/shared/checks/prepareChecks';
import type { CookieSummary } from '@ext/http/shared/cookieJar';
import type { ConnectionOptions, SecretValue } from '@ext/http/shared/environment';
import type { FolderPick, FolderPlan } from '@ext/http/shared/folder/folder.types';
import type { LivePage, LiveText } from '@ext/http/shared/live.types';
import type { MarkedText } from '@ext/http/shared/markedText';
import type { PreparedRequest } from '@ext/http/shared/prepareRequest';
import type { HttpReplyTable } from '@ext/http/shared/replyTable';
import type { ParsedRows } from '@ext/http/shared/run/dataFile';
import type { ScriptHeader } from '@ext/http/shared/scripts/script.types';
import type { HttpRoute } from '@ext/http/shared/route';
import type {
  HttpBodyPart,
  HttpBodyView,
  HttpOpenedBodyView,
  HttpSendOutcome
} from '@ext/http/shared/send.types';
import type {
  ExportCheck,
  ImportedContent,
  ImportPreview
} from '@ext/http/shared/transfer/import.types';
import type { OfferedEnvironment } from '@ext/http/shared/transfer/importFormats';
import type { ImportedEnvironment } from '@ext/http/shared/transfer/importResult';
import type { LiveNotice, SocketMessageOptions, SocketSent } from './live/liveDesk';
import type { CollectionText, PlanFolderParams } from '../folder/folderDesk';

/** What a send ends in. The values and headers as they came are for main alone, which takes them out for the window. */
export type EngineOutcome =
  | Exclude<HttpSendOutcome, { kind: 'reply' | 'scripts-not-allowed' }>
  | (Extract<HttpSendOutcome, { kind: 'reply' }> & {
      capturedValues?: readonly SecretValue[];
      /** As they came, for a script. */
      rawHeaders?: ScriptHeader[];
    });

/** Everything one send needs. It holds secrets: it goes from main to the worker and nowhere else. */
export interface EngineRequest {
  request: PreparedRequest;
  connection: ConnectionOptions;
  allowedOrigins: readonly string[];
  /** Redirects to other ones are not followed. */
  staysAtOrigin?: boolean;
  /** The environment whose cookies it uses and changes. Without one, it has none. */
  cookieJarId?: string;
  /** To find them in what a server writes. */
  secrets: readonly SecretValue[];
  maxBodyBytes: number;
  /** For a reply that is a secret itself, such as a token: it never reaches the disk. */
  keepsBodyInMemory?: boolean;
  /** The file the body of a successful reply goes to, whatever its size. */
  downloadTo?: string;
  /** What to look at in the reply, and what to take from it. */
  checks?: readonly PreparedCheck[];
  captures?: readonly PreparedCapture[];
  /**
   * Names of values that a script could read and may have put in, in a form nobody recognizes. They count as sent
   * wherever this request goes.
   */
  mayHold?: readonly string[];
  /** Whether main gets the headers of the reply as they came. */
  givesHeaders?: boolean;
  /** Someone looks at the reply while it arrives: an event stream is shown, and may last. */
  isWatched?: boolean;
  /** The `User-Agent` of a request that sets none. */
  userAgent: string;
}

/** A path comes from the system's file dialog, never from the window. */
export type ImportSource = { kind: 'text'; text: string } | { kind: 'file'; path: string };

/** What main needs to store the secrets of an import. It holds their values. */
export interface DraftSecrets {
  secrets: readonly SecretValue[];
  /** Names the import uses for something else. */
  reservedNames: string[];
  /** The environment itself, when that is what is imported. */
  environment?: ImportedEnvironment;
  servers: readonly OfferedEnvironment[];
}

/** What main asks of the worker and waits for. */
export interface EngineCalls {
  send: { params: { sendId: string; request: EngineRequest }; result: EngineOutcome };
  answer: { params: { sendId: string; isAllowed: boolean }; result: EngineOutcome };
  read: { params: { replyId: string; start: number; length: number }; result: HttpBodyPart };
  'open-view': { params: { replyId: string; view: HttpBodyView }; result: HttpOpenedBodyView };
  'read-table': { params: { replyId: string; path?: string }; result: HttpReplyTable };
  /** `id` is a reply's or a view's, as in `read`. */
  index: { params: { id: string; from: number }; result: BodyIndexStep };
  search: { params: { id: string; from: number; query: string }; result: BodySearchStep };
  'read-bytes': { params: { replyId: string; maxBytes: number }; result: Uint8Array };
  /** A whole reply with its secrets, for main alone. The caller limited its size when it sent the request. */
  'read-raw': { params: { replyId: string }; result: Uint8Array };
  /** The whole text of a reply with its secrets, for main alone. */
  'read-text': { params: { replyId: string }; result: string };
  /** From here on these are secrets in the body of that reply too. Answers with its start. */
  'hide-in-body': {
    params: { replyId: string; secrets: readonly SecretValue[] };
    result: HttpBodyPart;
  };
  /** The log of a live connection, named by its send. */
  'live-read': { params: { liveId: string; from: number }; result: LivePage };
  'live-text': { params: { liveId: string; entryId: number }; result: LiveText | undefined };
  'live-send': {
    params: { liveId: string; message: MarkedText } & SocketMessageOptions;
    result: SocketSent;
  };
  copy: { params: { replyId: string; destination: string }; result: void };
  cookies: { params: { jarId: string }; result: CookieSummary[] };
  /** `undefined` when the cookie is gone. */
  'cookie-value': { params: { jarId: string; cookieId: string }; result: string | undefined };
  /** Reads a file or a text, and keeps what it holds until `import-forget`. */
  'import-read': { params: { importId: string; source: ImportSource }; result: ImportPreview };
  'import-secrets': { params: { importId: string }; result: DraftSecrets };
  'import-take': {
    params: { importId: string; names: (readonly [string, string])[] };
    result: ImportedContent;
  };
  'import-forget': { params: { importId: string }; result: void };
  'export-check': { params: { content: string }; result: ExportCheck };
  /** The rows of a data file of a run. The path comes from the system's file dialog. */
  'read-data': { params: { path: string }; result: ParsedRows };
  'export-write': { params: { content: string; name: string; path: string }; result: void };
  'folder-inspect': { params: { root: string }; result: Pick<FolderPick, 'holds' | 'examples'> };
  /** Compares a collection with a folder, and keeps what would be done until a later plan replaces it. */
  'folder-plan': { params: PlanFolderParams; result: FolderPlan };
  'folder-write': { params: { planId: string; acceptedSecrets: string[] }; result: void };
  'folder-take': { params: { planId: string }; result: CollectionText };
  /** What both sides have in common once the plan is done. */
  'folder-settled': { params: { planId: string }; result: CollectionText };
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
  /** Ends a live connection well: its send answers with the reply. */
  | { type: 'live-stop'; liveId: string }
  | { type: 'discard'; replyIds: string[] }
  | ({ type: 'tunnel' } & TunnelAnswer)
  /** One cookie of a jar, or all of them. */
  | { type: 'forget-cookies'; jarId: string; cookieId?: string };

/** worker → main, one for each call. */
export type EngineAnswer =
  | { id: number; ok: true; result: EngineCalls[keyof EngineCalls]['result'] }
  | { id: number; ok: false; message: string };

/** worker → main, for a request with a route. One `hang-up` follows each `dial`, also one that was not answered yet. */
export type TunnelRequest =
  | { type: 'dial'; dialId: number; route: HttpRoute; target: { host: string; port: number } }
  /** With the error the request ended in, main answers whether the tunnel is what failed. */
  | { type: 'hang-up'; dialId: number; failure?: { message: string; code?: string } };

/** main → worker. A dial without a `tunnel` was refused, and `problem` says why. */
export interface TunnelAnswer {
  dialId: number;
  tunnel?: { socketPath: string; name: string };
  problem?: string;
}

/** worker → main: a download is being written beside its destination. Main removes the file if the worker stops first. */
export interface PartialFile {
  type: 'partial-file';
  path: string;
  isDone: boolean;
}

/** Everything the worker posts. */
export type EngineMessage =
  EngineAnswer | TunnelRequest | PartialFile | ({ type: 'live' } & LiveNotice);
