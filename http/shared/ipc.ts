import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import type { HttpRowsOutcome, HttpRowsRequest } from './blocks/rows.types';
import type { BodyIndexStep, BodySearchStep } from './bodyRows';
import type { CookieSummary } from './cookieJar';
import type {
  HttpEnvironmentChange,
  HttpEnvironmentSummary,
  NewSecrets,
  ProjectLink
} from './environmentSummary';
import type { FolderLink, FolderPick, FolderPlan, FolderPlanRequest } from './folder/folder.types';
import type { HttpHistoryEntry, HttpHistoryFilter, HttpHistoryRow } from './history.types';
import type {
  HttpAskingDatabase,
  HttpLiveChange,
  HttpLiveMessage,
  HttpLiveSent,
  LivePage,
  LiveText
} from './live.types';
import type { MockSettings, MockStart, MockStatus } from './mock/mock.types';
import type { HttpReplyTable } from './replyTable';
import type {
  HttpAnswer,
  HttpBodyPart,
  HttpBodyView,
  HttpCapturedValue,
  HttpOpenedBodyView,
  HttpPreview,
  HttpReply,
  HttpSendOutcome,
  HttpSendRequest,
  HttpSignInOutcome,
  HttpSignInRequest,
  HttpSignInStatus,
  HttpSignInTarget
} from './send.types';
import type {
  HttpRunAnswer,
  HttpRunData,
  HttpRunExportFormat,
  HttpRunPage,
  HttpRunStart,
  DatabaseQuery
} from './run/run.types';
import type { CopyCurlRequest, CopiedCurl } from './transfer/curlWithValues';
import type {
  ExportCheck,
  ImportedContent,
  ImportPreview,
  StoredSecrets,
  StoreSecretsRequest
} from './transfer/import.types';

// The HTTP client's IPC, merged into the core contract. Every channel here starts with `http:`, the prefix the manifest
// declares.
declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    /** Every saved environment, without secret values. */
    'http:env-list': { req: void; res: HttpEnvironmentSummary[] };
    /** Creates or changes an environment, and answers with its id. */
    'http:env-save': { req: HttpEnvironmentChange; res: { id: string } };
    /** Sends one request to the base URL of what the dialog holds. Saves nothing. */
    'http:env-test': { req: HttpEnvironmentChange; res: ConnectionTestResult };
    'http:env-set-projects': { req: { id: string; projects: ProjectLink[] }; res: void };
    'http:env-delete': { req: { id: string }; res: void };
    /** Adds secrets under names that are free, and answers with those names, in the same order. */
    'http:env-add-secrets': { req: NewSecrets; res: string[] };
    /** Fills in and sends a request. A question is an outcome too: `http:answer` gives the next one. */
    'http:send': { req: HttpSendRequest; res: HttpSendOutcome };
    /**
     * Sends a request that only reads, to an address its environment names, and answers with rows of its reply. Asks
     * nothing: what would is a refusal. `http:cancel` stops it.
     */
    'http:read-rows': { req: HttpRowsRequest; res: HttpRowsOutcome };
    'http:answer': { req: HttpAnswer; res: HttpSendOutcome };
    /** Stops a send, a widget's included, or a sign-in. */
    'http:cancel': { req: { sendId: string }; res: void };
    /** Entries of the log of a live connection, from the one with the id `from` on. */
    'http:live-read': { req: { liveId: string; from: number }; res: LivePage };
    /** The whole kept text of one entry. Nothing when it made room for later ones. */
    'http:live-text': { req: { liveId: string; entryId: number }; res: LiveText | undefined };
    /** Fills in a message and sends it over the WebSocket of a running send. After a question, call it again. */
    'http:live-send': { req: HttpLiveMessage; res: HttpLiveSent };
    /** Ends a live connection well: `http:send` answers with the reply, and what came is kept. */
    'http:live-stop': { req: { liveId: string }; res: void };
    /** What a request would send, secrets masked. Sends nothing. */
    'http:preview': { req: Omit<HttpSendRequest, 'sendId'>; res: HttpPreview };
    /**
     * Signs in with OAuth 2.0, in the system browser when the user has to, and keeps the token with the environment. A
     * question is an outcome too: `http:oauth-answer` gives the next one.
     */
    'http:oauth-start': { req: HttpSignInRequest; res: HttpSignInOutcome };
    'http:oauth-answer': { req: HttpAnswer; res: HttpSignInOutcome };
    'http:oauth-status': { req: HttpSignInTarget; res: HttpSignInStatus };
    /** Forgets the token of one sign-in. The provider is not told. */
    'http:oauth-clear': { req: HttpSignInTarget; res: void };
    /** An environment's cookies, without their values. They last until Darang closes. */
    'http:cookies-list': { req: { environmentId: string }; res: CookieSummary[] };
    /** The value of one cookie, for the user who asked to see it. */
    'http:cookie-reveal': {
      req: { environmentId: string; cookieId: string };
      res: string | undefined;
    };
    /** Removes one cookie, or all of them without a `cookieId`. */
    'http:cookies-remove': { req: { environmentId: string; cookieId?: string }; res: void };
    /** The values captured from replies for an environment, without the values. They last until Darang closes. */
    'http:captured-list': { req: { environmentId: string }; res: HttpCapturedValue[] };
    /** One of them, for the user who asked to see it. */
    'http:captured-reveal': {
      req: { environmentId: string; name: string };
      res: string | undefined;
    };
    /** Removes one of them, or all without a `name`. */
    'http:captured-remove': { req: { environmentId: string; name?: string }; res: void };
    /**
     * Opens a text body formatted or filtered. The view's id works like a `replyId` in `http:read-body`,
     * `http:index-body` and `http:search-body`, until the reply is discarded or several newer views of it are opened.
     */
    'http:open-body-view': {
      req: { replyId: string; view: HttpBodyView };
      res: HttpOpenedBodyView;
    };
    /**
     * The lists in a JSON body, and the rows of the one at `path`, or else of the first. Secrets are masked. Values are
     * JSON as the server wrote it, so numbers keep every digit.
     */
    'http:read-table': { req: { replyId: string; path?: string }; res: HttpReplyTable };
    /** The pages of a text body from byte `from`: some of them, and where to go on. */
    'http:index-body': { req: { replyId: string; from: number }; res: BodyIndexStep };
    /** The next matches from the page at `from`, and where to go on. */
    'http:search-body': {
      req: { replyId: string; from: number; query: string };
      res: BodySearchStep;
    };
    /** Part of a text body, secrets masked. */
    'http:read-body': {
      req: { replyId: string; start: number; length: number };
      res: HttpBodyPart;
    };
    /** A whole body that is not text, for showing an image. */
    'http:read-image': { req: { replyId: string }; res: Uint8Array };
    /**
     * Asks for a file, and notes that this request may send it from this device. Without a request, it is for the
     * environment being edited, which may use it once saved. Answers with its path, or nothing when none was picked.
     */
    'http:pick-file': { req: { requestId?: string }; res: string | undefined };
    /** Asks where to save the body, as the server sent it. Answers whether it was saved. */
    'http:save-body': { req: { replyId: string; suggestedName: string }; res: boolean };
    /** Deletes bodies nobody shows any more. */
    'http:discard': { req: { replyIds: string[] }; res: void };
    /** Earlier requests of this device, the last one first. */
    'http:history-list': { req: HttpHistoryFilter; res: HttpHistoryRow[] };
    'http:history-get': { req: { id: string }; res: HttpHistoryEntry | undefined };
    /** Of one collection, or everything. */
    'http:history-clear': { req: { collectionId?: string }; res: void };
    /** Asks for a file to import, or takes a text, and says what is in it. Nothing when no file was picked. */
    'http:import-read': { req: { text?: string }; res: ImportPreview | undefined };
    /** Stores the secrets of an import that was read, in an environment that is there or a new one. */
    'http:import-store': { req: StoreSecretsRequest; res: StoredSecrets };
    /** The import, to be saved by the window. `names` is what `http:import-store` answered. */
    'http:import-take': {
      req: { importId: string; names: StoredSecrets['names'] };
      res: ImportedContent;
    };
    'http:import-forget': { req: { importId: string }; res: void };
    /** What an exported collection would lack, and which credentials it would give away. */
    'http:export-check': { req: { content: string }; res: ExportCheck };
    /** Asks where to save a collection, as collection JSON. Answers whether it was saved. */
    'http:export-save': { req: { content: string; name: string }; res: boolean };
    /** Copies a request as a cURL command with every variable and secret filled in. */
    'http:copy-curl': { req: CopyCurlRequest; res: CopiedCurl };
    /** Asks for a CSV or JSON file with a row for each iteration of a run, and keeps the rows. */
    'http:run-pick-data': { req: void; res: HttpRunData | undefined };
    /** Which of these scripts may run on this device, in the same order. */
    'http:scripts-check': { req: { texts: string[] }; res: boolean[] };
    /** Lets these scripts run on this device: the user wrote them here, or read them and agreed. */
    'http:scripts-allow': { req: { texts: string[] }; res: void };
    /** Runs a query that only reads, and keeps its rows for a run. */
    'http:run-query-data': { req: DatabaseQuery; res: HttpRunData };
    'http:run-forget-data': { req: { dataId: string }; res: void };
    /** Starts a run in main. `http:run-changed` says when there is more of its report to read. */
    'http:run-start': { req: HttpRunStart; res: { runId: string } };
    /** The report from the entry at `from`. Nothing when it is gone. */
    'http:run-read': { req: { runId: string; from: number }; res: HttpRunPage | undefined };
    'http:run-answer': { req: HttpRunAnswer; res: void };
    'http:run-cancel': { req: { runId: string }; res: void };
    /** Stops a run that still goes on, and forgets its report. */
    'http:run-discard': { req: { runId: string }; res: void };
    /**
     * The last report of a folder or a collection, for a window that lost it, and the run of this collection that goes
     * on now.
     */
    'http:run-find': {
      req: { collectionId: string; folderId?: string };
      res: { runId?: string; runningId?: string };
    };
    /** The reply of a failed request, when it was kept. */
    'http:run-reply': { req: { runId: string; entry: number }; res: HttpReply | undefined };
    /** Asks where to save the report of a run that ended. Answers whether it was saved. */
    'http:run-export': { req: { runId: string; format: HttpRunExportFormat }; res: boolean };
    /** The collections of this device that are kept in a folder too. */
    'http:folder-links': { req: void; res: FolderLink[] };
    /** Asks for a folder, and says what is in it. Nothing when none was picked. */
    'http:folder-pick': { req: void; res: FolderPick | undefined };
    /** Links a collection to the folder that was picked. Neither of them is changed. */
    'http:folder-connect': { req: { pickId: string; collectionId: string }; res: FolderLink };
    /** Forgets the link. The files stay. */
    'http:folder-disconnect': { req: { collectionId: string }; res: void };
    /** What a write or a read would do. Changes neither side. */
    'http:folder-plan': { req: FolderPlanRequest; res: FolderPlan };
    /** Writes the files of a plan. Refused while a credential in them is not accepted by its key. */
    'http:folder-write': { req: { planId: string; acceptedSecrets: string[] }; res: void };
    /** The collection a read ends in, to be saved by the window. */
    'http:folder-take': { req: { planId: string }; res: { name: string; content: string } };
    /** The window saved it as this collection, which is linked to the folder from now on. */
    'http:folder-taken': { req: { planId: string; collectionId: string }; res: void };
    /**
     * Serves the examples of a collection on this machine, and answers once it listens. It ends with the window that
     * asked, and rejects with why it cannot listen.
     */
    'http:mock-start': { req: MockStart; res: void };
    /** Changes what a running server answers. */
    'http:mock-update': { req: MockSettings & { collectionId: string }; res: void };
    /** Answers once the port is free. The log stays until the next start of the app. */
    'http:mock-stop': { req: { collectionId: string }; res: void };
    'http:mock-status': { req: { collectionId: string }; res: MockStatus };
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'http:history-changed': undefined;
    /** A live connection opened, or its log grew. At most ten times a second for each. */
    'http:live-changed': HttpLiveChange;
    'http:asking-database': HttpAskingDatabase;
    'http:captured-changed': undefined;
    'http:run-changed': { runId: string };
    'http:mock-changed': { collectionId: string };
  }
}
