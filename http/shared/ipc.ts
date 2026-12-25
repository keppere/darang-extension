import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import type { BodyIndexStep, BodySearchStep } from './bodyRows';
import type { CookieSummary } from './cookieJar';
import type {
  HttpEnvironmentChange,
  HttpEnvironmentSummary,
  NewSecrets,
  ProjectLink
} from './environmentSummary';
import type { HttpHistoryEntry, HttpHistoryFilter, HttpHistoryRow } from './history.types';
import type {
  HttpAnswer,
  HttpBodyPart,
  HttpBodyView,
  HttpOpenedBodyView,
  HttpPreview,
  HttpSendOutcome,
  HttpSendRequest,
  HttpSignInOutcome,
  HttpSignInRequest,
  HttpSignInStatus,
  HttpSignInTarget
} from './send.types';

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
    'http:answer': { req: HttpAnswer; res: HttpSendOutcome };
    /** Stops a send or a sign-in. */
    'http:cancel': { req: { sendId: string }; res: void };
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
    /**
     * Opens a text body formatted or filtered. The view's id works like a `replyId` in `http:read-body`,
     * `http:index-body` and `http:search-body`, until the reply is discarded or several newer views of it are opened.
     */
    'http:open-body-view': {
      req: { replyId: string; view: HttpBodyView };
      res: HttpOpenedBodyView;
    };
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
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'http:history-changed': undefined;
  }
}
