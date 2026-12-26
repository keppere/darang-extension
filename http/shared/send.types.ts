import type { LiveEnd } from './live.types';
import type { BodyFormat } from './bodyFormat';
import type {
  HttpAuth,
  HttpCapture,
  HttpCheck,
  HttpField,
  HttpRequestTemplate,
  HttpScripts,
  HttpVariable
} from './collection.types';
import type { RedirectStop } from './redirects';
import type { ScriptLog, ScriptPhase } from './scripts/script.types';
import type { FillProblem } from './variables';

/** One send, as the window asks for it: templates and ids. Main fills it in. */
export interface HttpSendRequest {
  /** Made by the window, so that it can cancel before the first answer. */
  sendId: string;
  /** Without one, there are no secrets and the connection has the default settings. */
  environmentId?: string;
  /** The request the user picked files for. Without it, a body with a file is refused. */
  requestId?: string;
  /** Its `auth` is the one it uses, inherited ones resolved (`signInOf`). Without one, the environment's applies. */
  request: HttpRequestTemplate;
  collectionVariables: HttpVariable[];
  /** Its own values for variables, which never add to where the environment lets it go. */
  values?: HttpField[];
  /** What to look at in the reply, and what to take from it for later requests. */
  checks?: HttpCheck[];
  captures?: HttpCapture[];
  scripts?: HttpScripts;
  /** Where it is saved and what it is called, for the history. */
  collectionId?: string;
  name?: string;
  /** Bytes of a body that are kept. Main keeps it within its own limits. */
  maxBodyBytes?: number;
  /** Asks for a file first and writes the body there, whatever its size. An error page is still a reply to read. */
  download?: { suggestedName: string };
}

export type RequestProblem = FillProblem & {
  place: 'method' | 'url' | 'header' | 'body' | 'sign-in' | 'environment' | 'settings';
};

/** A question that must be answered before anything more is sent. */
export interface HttpAsk {
  origin: string;
  /** Names of the secrets that would go there. */
  secrets: string[];
  /** Which of those are values captured from replies. */
  captured?: string[];
  sendsFiles: boolean;
  /** The server sent the request on to this origin, as opposed to the user's own URL. */
  isRedirect: boolean;
  /** It is the sign-in that goes there for a token, before the request. */
  isSignIn?: true;
  /** Not when the origin itself holds a secret, which is masked here. */
  canRemember: boolean;
}

export interface HttpTimings {
  /** Milliseconds each. A step that did not happen is absent. */
  queued?: number;
  dns?: number;
  connect?: number;
  tls?: number;
  waiting?: number;
  download?: number;
  /** Without `queued`. */
  total: number;
}

export interface ShownHeader {
  name: string;
  value: string;
}

export interface HttpTlsInfo {
  protocol: string;
  cipher: string;
  subject: string;
  issuer: string;
  validTo: string;
  /** Why the certificate would not have passed, when the environment does not check them. */
  problem?: string;
}

/** One request of a send, with its secrets masked. */
export interface HttpHop {
  method: string;
  url: string;
  /** Everything that was sent, what the engine added included. */
  headers: ShownHeader[];
  /** Taken out because the redirect led elsewhere. */
  droppedHeaders: string[];
  /** The proxy it went through. */
  proxy?: string;
  /** The name of the saved host or cluster it went through. */
  route?: string;
  status?: number;
  timings: HttpTimings;
}

/** How long a send took with its redirects, without the time it waited for its turn or an answer. */
export const totalTimeOf = (hops: readonly HttpHop[]): number =>
  hops.reduce((sum, { timings }) => sum + timings.total, 0);

export type HttpBodyProblem =
  | { kind: 'too-large'; limit: number }
  /** The connection ended early, or the body is not what its headers say. */
  | { kind: 'incomplete'; message: string }
  | { kind: 'unknown-encoding'; encoding: string };

/** A part of a reply's body as text, from byte `start` to `end`, with secrets masked. */
export interface HttpBodyPart {
  text: string;
  start: number;
  end: number;
}

/** Another way to show a text body. */
export type HttpBodyView =
  | { kind: 'formatted'; format: BodyFormat }
  /** The values a JSONPath leads to. */
  | { kind: 'filter'; path: string };

export type HttpOpenedBodyView =
  /** `count` is how many values a filter found. */
  | { ok: true; viewId: string; count?: number }
  | { ok: false; reason: 'too-large' | 'not-formattable' }
  | { ok: false; reason: 'bad-filter'; message: string };

/** What became of one check. It holds no secret: a value with one in it is masked. */
export interface HttpCheckResult {
  id: string;
  /** What was looked at, such as "Status" or a path. */
  subject: string;
  /** What it should be, such as "is 200". Absent for a check this version does not know. */
  demand?: string;
  isPassed: boolean;
  /** What came. */
  actual?: string;
  /** Why there was nothing to compare. */
  problem?: string;
}

/** Whether a value of the reply was saved, without the value. */
export interface HttpCaptureResult {
  id: string;
  variable: string;
  /** Why it was not saved. An earlier value of the variable is kept then. */
  problem?: string;
}

/** A value saved from a reply, as the window lists it. */
export interface HttpCapturedValue {
  name: string;
  /** Milliseconds since 1970. */
  capturedAt: number;
  /** The name of the request that brought it. */
  from?: string;
}

/** What a script wrote and why it failed, with secrets masked. Its checks are among those of the reply. */
export interface HttpScriptReport {
  phase: ScriptPhase;
  logs: ScriptLog[];
  /** What Darang did not do as the script said, such as a variable it did not save. */
  notes: string[];
  failure?: { message: string; line?: number };
}

export interface HttpReply {
  /** Names the body for `http:read-body`, `http:save-body` and `http:discard`. */
  replyId: string;
  status: number;
  statusText: string;
  httpVersion: string;
  headers: ShownHeader[];
  tls?: HttpTlsInfo;
  /** In order; the last one gave this reply. */
  hops: HttpHop[];
  timings: HttpTimings;
  body: {
    /** Decoded bytes. */
    size: number;
    isText: boolean;
    contentType?: string;
    problem?: HttpBodyProblem;
    /** The start of a text body. */
    firstPart?: HttpBodyPart;
    /** The file a download was written to. Then the body is nowhere else. */
    savedTo?: string;
    /** Whether that file has a secret of the environment in it, when it does or may. */
    savedSecrets?: 'found' | 'not-searched';
  };
  /** Why the redirect this reply asks for was not followed. */
  stoppedRedirect?: RedirectStop;
  /** A 401 to the token of the request's OAuth 2.0 sign-in. */
  isSignInRefused?: true;
  /** Absent for a request that has none. */
  checks?: HttpCheckResult[];
  captured?: HttpCaptureResult[];
  /** Of the scripts that ran, in order. */
  scripts?: HttpScriptReport[];
  /** Of a WebSocket, or of an event stream that was shown while it arrived. */
  live?: LiveEnd;
}

export type HttpSendOutcome =
  | { kind: 'reply'; reply: HttpReply }
  /** Waits for `http:answer`, which gives the next outcome. */
  | { kind: 'ask'; ask: HttpAsk }
  /** Nothing was sent. */
  | { kind: 'problems'; problems: RequestProblem[] }
  | {
      kind: 'failed';
      message: string;
      hops: HttpHop[];
      scripts?: HttpScriptReport[];
      /** The window did not send it, for the reason in `message`. */
      isUnsent?: true;
    }
  /** Nothing was sent: the request has a script that nobody allowed on this device (`http:scripts-allow`). */
  | { kind: 'scripts-not-allowed' }
  | { kind: 'cancelled' };

export interface HttpAnswer {
  sendId: string;
  isAllowed: boolean;
  /** Adds the origin to the environment's allowed ones. */
  shouldRemember?: boolean;
}

/** An OAuth 2.0 sign-in, as a request that uses it names it. */
export interface HttpSignInTarget {
  environmentId?: string;
  /** Without one, the environment's. */
  auth?: HttpAuth;
  collectionVariables: HttpVariable[];
  /** Of the request it is for. */
  values?: HttpField[];
}

export interface HttpSignInRequest extends HttpSignInTarget {
  /** Made by the window, for `http:oauth-answer` and `http:cancel`. */
  signInId: string;
}

/** The window never gets a token, only this. */
export interface HttpSignInStatus {
  /** There is a token that can be used or renewed. */
  isSignedIn: boolean;
  /** When the current token ends, in milliseconds. */
  expiresAt?: number;
  /** Whether a new token follows without another sign-in. */
  renewsItself: boolean;
}

export type HttpSignInOutcome =
  | { kind: 'signed-in'; status: HttpSignInStatus }
  /** Waits for `http:oauth-answer`, which gives the next outcome. */
  | { kind: 'ask'; ask: HttpAsk }
  | { kind: 'problems'; problems: RequestProblem[] }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' };

/** What a request would send, with secrets masked. */
export type HttpPreview =
  | {
      ok: true;
      method: string;
      url: string;
      headers: ShownHeader[];
      body?: string;
      /** Secrets that would need the user's approval for this URL's origin. */
      secretsToApprove: string[];
      /** The captured values it uses, by name. */
      captured: string[];
    }
  | { ok: false; problems: RequestProblem[] };
