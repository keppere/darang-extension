import { randomUUID } from 'node:crypto';
import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import { clamp } from '@shared/utils/math';
import { placeOfSignature } from '../shared/signing';
import type { HttpRequestTemplate } from '../shared/collection.types';
import {
  environmentSecretValues,
  type HttpEnvironment,
  type SecretValue
} from '../shared/environment';
import { certificateProblems, ungrantedFiles } from '../shared/fileGrants';
import { maskHeader } from '../shared/headers';
import {
  maskMarked,
  SECRET_MASK,
  secretNamesIn,
  secretText,
  type MarkedText
} from '../shared/markedText';
import { allowedOriginsOf } from '../shared/origins';
import { prepareRequest, type PreparedRequest } from '../shared/prepareRequest';
import { shownBody, textsOf } from '../shared/requestBody';
import { DEFAULT_REPLY_BYTES, MAX_REPLY_BYTES, MIN_REPLY_BYTES } from '../shared/replyLimit';
import type {
  HttpAnswer,
  HttpPreview,
  HttpScriptReport,
  HttpSendOutcome,
  HttpSendRequest,
  RequestProblem,
  ShownHeader
} from '../shared/send.types';
import { tokenSignInOf } from '../shared/signIn';
import { createVariableScope, type VariableScope } from '../shared/variables';
import { valueProblems } from '../shared/valueRules';
import { prepareCaptures, prepareChecks } from '../shared/checks/prepareChecks';
import type { CapturedValues } from './capturedValues';
import { captureKeeper, type OutdatedValues } from './run/outdatedValues';
import { withDatabaseChecks, type RunReadOnlyQuery } from './checks/databaseChecks';
import { Conversations, type Turn } from './conversations';
import type { EngineClient } from './engineClient';
import type { FinalOutcome, OpenEnvironment, SendThroughEngine } from './exchange';
import type { ScriptHeader } from '../shared/scripts/script.types';
import { isBlankScript, scriptTextsOf } from '../shared/scripts/scriptTexts';
import type { HttpAskingDatabase } from '../shared/live.types';
import type { LiveSends } from './liveSends';
import type { RequestHistory } from './requestHistory';
import type { ScriptClient } from './scripts/scriptClient';
import { SendScripts } from './scripts/scriptedSend';
import { ACCESS_TOKEN, effectiveAuth, type SignIns } from './signIn';
import { testEnvironment } from './testEnvironment';
import { withReply } from './withReply';

/** Stands for a token while a request is checked or shown. */
const PLACEHOLDER_TOKEN = secretText('token', ACCESS_TOKEN);

const ONLY_IN_ITS_TAB =
  'This request opens a WebSocket. That works only in its own tab, where you can send and read messages.';

/** A WebSocket has no reply to look into. */
const withoutReplyWork = (
  sending: Omit<HttpSendRequest, 'sendId'>
): Omit<HttpSendRequest, 'sendId'> => ({
  ...sending,
  checks: undefined,
  captures: undefined,
  scripts: sending.scripts && { ...sending.scripts, after: undefined }
});

export interface RequestRunnerDeps {
  engine: Pick<EngineClient, 'call' | 'discard'>;
  liveSends: Pick<LiveSends, 'open' | 'close'>;
  sendThroughEngine: SendThroughEngine;
  signIns: Pick<SignIns, 'accessToken'>;
  openEnvironment(id: string): Promise<HttpEnvironment>;
  history: RequestHistory;
  captured: Pick<CapturedValues, 'valuesOf' | 'secretsOf' | 'keep' | 'remove'>;
  /** The scripts of one collection run in a process of their own. */
  scripts: {
    clientOf(ownerId: string): Pick<ScriptClient, 'run'>;
    isAllowed(text: string): boolean;
  };
  /** Asks a saved connection, for the checks that look into a database. */
  runQuery: RunReadOnlyQuery;
  /** The reply of a send is there, and a database is asked now. */
  onAsking(asking: HttpAskingDatabase): void;
  /** The files the user picked on this device: for a request's body, and for an environment's certificates. */
  grantedFiles: {
    ofRequest(requestId: string): string[];
    ofEnvironment(environmentId: string): string[];
  };
}

/** A request as it is about to leave, with its secrets masked. */
export interface ShownRequest {
  method: string;
  url: string;
  origin: string;
  headers: ShownHeader[];
  body?: string;
  /** Names of the secrets in it. */
  secrets: string[];
  /** The environment's base URL or an address the user allowed for it. */
  goesToKnownOrigin: boolean;
}

/** For a send with nobody to answer questions. */
export interface UnattendedSend {
  signal: AbortSignal;
  /** Decides about exactly what is sent then. */
  approve(request: ShownRequest): Promise<boolean>;
  /** `false` keeps it out of the history, for what is sent again and again. */
  isRecorded?: boolean;
  /** Keeps the variables its scripts set, as a run does, for the requests after it. */
  keepsVariables?: boolean;
  /** Of the run it belongs to. */
  outdated?: OutdatedValues;
}

/** One request of a run. */
export interface SendInRun {
  /** From 1. */
  iteration?: number;
  turn: Turn;
  /** As it was when the run began: what the user agreed to is what is sent. */
  opened: OpenEnvironment | undefined;
  /** The columns of the iteration's row. */
  row: ReadonlyMap<string, string | undefined> | undefined;
  /** The same for the whole run. */
  outdated: OutdatedValues;
}

/** Resolves to a path the user picked in the system's dialog. */
export type ChooseFile = () => Promise<string | undefined>;

type RunOptions = Partial<Omit<UnattendedSend, 'signal'>> & {
  /** The window's name for it, when a user looks at it. */
  sendId?: string;
  chooseFile?: ChooseFile;
  inRun?: SendInRun;
};

export interface RequestRunner {
  /** `chooseFile` asks where a download goes. */
  send(request: HttpSendRequest, chooseFile?: ChooseFile): Promise<HttpSendOutcome>;
  answer(answer: HttpAnswer): Promise<HttpSendOutcome>;
  /** Sends what `approve` agrees to, and nothing to anyone else: a question on the way is a no. */
  sendUnattended(
    request: Omit<HttpSendRequest, 'sendId' | 'download'>,
    options: UnattendedSend
  ): Promise<FinalOutcome>;
  /** Sends a request of a run. The history has nothing of it: a long run would push out what the user sent. */
  sendInRun(
    request: Omit<HttpSendRequest, 'sendId' | 'download' | 'environmentId'>,
    options: SendInRun
  ): Promise<FinalOutcome>;
  cancel(sendId: string): void;
  cancelAll(): void;
  preview(request: Omit<HttpSendRequest, 'sendId'>): Promise<HttpPreview>;
  /** Whether anything answers at an environment's base URL. */
  test(
    environment: HttpEnvironment,
    grantedFiles: readonly string[]
  ): Promise<ConnectionTestResult>;
}

/** The names that stand for a captured value: a secret of the same name comes before one. */
const capturedAmong = (
  names: readonly string[],
  opened: OpenEnvironment | undefined,
  captured: ReadonlyMap<string, string> | undefined
): string[] =>
  names.filter(
    name =>
      captured?.has(name) &&
      !opened?.environment.secrets.some(secret => secret.name.trim() === name)
  );

function shownRequest(
  { method, url, origin, headers, body, signing }: PreparedRequest,
  opened: OpenEnvironment | undefined,
  mayHold: readonly string[] = []
): ShownRequest {
  const names = secretNamesIn(url, ...headers.map(({ value }) => value), ...textsOf(body ?? []));
  return {
    method,
    url: maskMarked(url),
    origin,
    headers: [
      ...headers.map(maskHeader),
      ...(signing && placeOfSignature(signing.signer) === 'header'
        ? [{ name: 'Authorization', value: SECRET_MASK }]
        : [])
    ],
    body: body && shownBody(body),
    secrets: [...new Set([...names, ...(signing?.secrets ?? []), ...mayHold])],
    goesToKnownOrigin: opened !== undefined && allowedOriginsOf(opened.environment).has(origin)
  };
}

/** With what the scripts wrote, where any ran. */
function withReports(outcome: FinalOutcome, reports: readonly HttpScriptReport[]): FinalOutcome {
  if (reports.length === 0) return outcome;
  const scripts = [...reports];
  if (outcome.kind === 'failed') return { ...outcome, scripts };
  return outcome.kind === 'reply' ? { ...outcome, reply: { ...outcome.reply, scripts } } : outcome;
}

/** Of a request that was sent with a token. */
const withRefusedSignIn = (outcome: FinalOutcome): FinalOutcome =>
  outcome.kind === 'reply' && outcome.reply.status === 401
    ? { ...outcome, reply: { ...outcome.reply, isSignInRefused: true } }
    : outcome;

/** The last value of each name, without those that have none in the end. */
function withValues(entries: Iterable<[string, string | undefined]>): Map<string, string> {
  const values = new Map<string, string>();
  for (const [name, value] of entries) {
    if (value === undefined) values.delete(name);
    else values.set(name, value);
  }
  return values;
}

type KeptValues = Pick<CapturedValues, 'valuesOf' | 'secretsOf'>;

function scopeOf(
  kept: KeptValues,
  opened: OpenEnvironment | undefined,
  { collectionVariables, values }: Pick<HttpSendRequest, 'collectionVariables' | 'values'>,
  { inRun, outdated }: Pick<RunOptions, 'inRun' | 'outdated'> = {},
  /** Set by scripts of this send, and kept nowhere else. */
  own: ReadonlyMap<string, string | undefined> = new Map()
): VariableScope {
  return createVariableScope({
    // Without an environment, nothing a script could read is a secret, and neither is what it sets.
    run: opened ? inRun?.row : withValues([...own, ...withValues(inRun?.row ?? [])]),
    scripted: withValues(own),
    values,
    captured: opened && withValues([...kept.valuesOf(opened.id), ...own]),
    isOutdated: outdated && (name => outdated.has(opened?.id, name)),
    environment: opened?.environment,
    collection: { variables: collectionVariables }
  });
}

/** What a database may not get, and what is masked in what it says. */
function secretsOf(
  kept: KeptValues,
  opened: OpenEnvironment | undefined,
  more: readonly SecretValue[]
) {
  const ofEnvironment = opened ? environmentSecretValues(opened.environment) : [];
  const captured = opened ? kept.secretsOf(opened.id) : [];
  return {
    secretNames: new Set(ofEnvironment.map(({ name }) => name.trim())),
    secrets: [...ofEnvironment, ...captured, ...more]
  };
}

/** The files of a body, and the certificates of an environment, that nobody picked here. */
function fileProblems(
  requestId: string | undefined,
  body: HttpRequestTemplate['body'],
  opened: OpenEnvironment | undefined,
  grantedFiles: RequestRunnerDeps['grantedFiles']
): RequestProblem[] {
  const granted = requestId ? grantedFiles.ofRequest(requestId) : [];
  const ofBody = ungrantedFiles(body, granted).map((path): RequestProblem => ({
    kind: 'file-not-picked',
    path,
    place: 'body'
  }));
  if (!opened) return ofBody;
  const picked = grantedFiles.ofEnvironment(opened.id);
  return [...ofBody, ...certificateProblems(opened.environment.network, picked)];
}

const replyLimitOf = ({ maxBodyBytes = DEFAULT_REPLY_BYTES }: Omit<HttpSendRequest, 'sendId'>) =>
  clamp(maxBodyBytes, MIN_REPLY_BYTES, MAX_REPLY_BYTES);

const capturesOf = (
  { captures, collectionVariables, values }: Omit<HttpSendRequest, 'sendId'>,
  opened: OpenEnvironment | undefined
) =>
  captures &&
  prepareCaptures(captures, { environment: opened?.environment, collectionVariables, values });

type Run = (
  given: Omit<HttpSendRequest, 'sendId'>,
  turn: Turn,
  options?: RunOptions
) => Promise<FinalOutcome>;

/** Sends what `approve` agrees to. A question on the way is answered with that, and never with more. */
async function sendUnattended(
  run: Run,
  sending: Omit<HttpSendRequest, 'sendId' | 'download'>,
  { signal, approve, ...options }: UnattendedSend
): Promise<FinalOutcome> {
  let approved: ShownRequest | undefined;
  const turn: Turn = {
    signal,
    // A sign-in at the same server can need a secret that the request itself did not name.
    ask: async ({ origin, isRedirect, secrets }) => ({
      isAllowed:
        !isRedirect &&
        origin === approved?.origin &&
        secrets.every(name => approved?.secrets.includes(name))
    })
  };
  try {
    return await run(sending, turn, {
      ...options,
      async approve(request) {
        if (!(await approve(request))) return false;
        approved = request;
        return true;
      }
    });
  } catch (err) {
    if (signal.aborted) return { kind: 'cancelled' };
    throw err;
  }
}

/** A request with its environment and variables, not filled in yet. */
interface OpenedRequest {
  opened: OpenEnvironment | undefined;
  captured: ReadonlyMap<string, string> | undefined;
  scope: VariableScope;
  valueProblems: RequestProblem[];
  request: HttpRequestTemplate;
}

function previewOf(
  { opened, captured, scope, request, valueProblems: wrong }: OpenedRequest,
  requestId: string | undefined,
  grantedFiles: RequestRunnerDeps['grantedFiles']
): HttpPreview {
  if (wrong.length > 0) return { ok: false, problems: wrong };
  const token = tokenSignInOf(request) && PLACEHOLDER_TOKEN;
  const prepared = prepareRequest(request, scope, token);
  const problems = fileProblems(requestId, request.body, opened, grantedFiles);
  if (!prepared.ok) return { ok: false, problems: [...prepared.problems, ...problems] };
  if (problems.length > 0) return { ok: false, problems };
  const {
    origin: _,
    secrets,
    goesToKnownOrigin,
    ...shown
  } = shownRequest(prepared.request, opened);
  return {
    ok: true,
    ...shown,
    secretsToApprove: goesToKnownOrigin ? [] : secrets,
    captured: capturedAmong(secrets, opened, captured)
  };
}

/** Whatever becomes of a request of a run, the names it was to capture and did not are outdated then. */
const notingCaptures =
  (
    send: (
      given: Omit<HttpSendRequest, 'sendId'>,
      turn: Turn,
      options: RunOptions,
      noteCaptures: ReturnType<typeof captureKeeper> | undefined
    ) => Promise<FinalOutcome>,
    captured: RequestRunnerDeps['captured']
  ): Run =>
  async (given, turn, options = {}) => {
    const { inRun, outdated } = options;
    const environmentId = inRun ? inRun.opened?.id : given.environmentId;
    const { signal } = turn;
    const noteCaptures =
      outdated && captureKeeper(given, environmentId, { outdated, captured, signal });
    try {
      return await send(given, turn, options, noteCaptures);
    } finally {
      noteCaptures?.();
    }
  };

/** Fills requests in and hands them to the engine. What it returns to the window holds no secret. */
export function createRequestRunner(deps: RequestRunnerDeps): RequestRunner {
  const sends = new Conversations<FinalOutcome>();

  async function openSaved(id: string | undefined): Promise<OpenEnvironment | undefined> {
    return id ? { id, environment: await deps.openEnvironment(id) } : undefined;
  }

  async function open(
    sending: Omit<HttpSendRequest, 'sendId'>,
    ofRun: Pick<RunOptions, 'inRun' | 'outdated'> = {}
  ): Promise<OpenedRequest> {
    const { inRun } = ofRun;
    const { environmentId, request, values } = sending;
    const opened = inRun ? inRun.opened : await openSaved(environmentId);
    const environment = opened?.environment;
    const captured = opened && deps.captured.valuesOf(opened.id);
    return {
      opened,
      captured,
      scope: scopeOf(deps.captured, opened, sending, ofRun),
      valueProblems: valueProblems(values, environment),
      request: { ...request, auth: effectiveAuth(request.auth, environment) }
    };
  }

  async function sendOne(
    given: Omit<HttpSendRequest, 'sendId'>,
    turn: Turn,
    {
      sendId,
      chooseFile,
      approve,
      isRecorded = true,
      keepsVariables = approve === undefined,
      inRun,
      outdated
    }: RunOptions,
    noteCaptures: ReturnType<typeof captureKeeper> | undefined
  ): Promise<FinalOutcome> {
    const isSocket = given.request.socket !== undefined;
    if (isSocket && sendId === undefined) {
      return { kind: 'failed', message: ONLY_IN_ITS_TAB, hops: [] };
    }
    const sending = isSocket ? withoutReplyWork(given) : given;
    const { requestId, collectionVariables, values, scripts = {} } = sending;
    if (!scriptTextsOf(scripts).every(deps.scripts.isAllowed)) {
      return { kind: 'scripts-not-allowed' };
    }
    const {
      opened,
      request: template,
      valueProblems: wrong
    } = await open(sending, {
      inRun,
      outdated
    });
    turn.signal.throwIfAborted();
    // Before a script could see one.
    if (wrong.length > 0) return { kind: 'problems', problems: wrong };
    const moreSecrets: SecretValue[] = [];
    const sendScripts = new SendScripts(
      {
        scripts,
        opened,
        collectionVariables,
        values,
        name: sending.name,
        iteration: inRun?.iteration,
        row: inRun?.row,
        moreSecrets,
        keepsVariables,
        scopeWith: own => scopeOf(deps.captured, opened, sending, { inRun, outdated }, own),
        outdated,
        signal: turn.signal
      },
      {
        client: deps.scripts.clientOf(sending.collectionId ?? requestId ?? ''),
        captured: deps.captured,
        engine: deps.engine
      }
    );
    const before = await sendScripts.before(template);
    turn.signal.throwIfAborted();
    if (!before.ok) {
      return { kind: 'failed', message: before.failure, hops: [], scripts: sendScripts.reports };
    }
    const { request, scope } = before;
    const problems = fileProblems(
      requestId,
      isSocket ? undefined : request.body,
      opened,
      deps.grantedFiles
    );
    const signIn = tokenSignInOf(request);
    // Everything else must be right before a token is asked for.
    const checked = prepareRequest(request, scope, signIn && PLACEHOLDER_TOKEN);
    if (!checked.ok) return { kind: 'problems', problems: [...checked.problems, ...problems] };
    if (problems.length > 0) return { kind: 'problems', problems };
    const toApprove = sendScripts.marked(checked.request);
    const shown = approve && shownRequest(toApprove.request, opened, toApprove.mayHold);
    if (shown && !(await approve(shown))) return { kind: 'cancelled' };
    turn.signal.throwIfAborted();

    const downloadTo = isSocket ? undefined : await chooseFile?.();
    turn.signal.throwIfAborted();
    if (chooseFile && !isSocket && downloadTo === undefined) return { kind: 'cancelled' };

    const recordEnd = isRecorded && !inRun ? deps.history.start(given) : undefined;
    let accessToken: MarkedText | undefined;
    if (signIn) {
      const outcome = await deps.signIns.accessToken({ auth: signIn, opened, scope }, turn);
      if (outcome.kind === 'failed') {
        const failed = { kind: 'failed' as const, message: outcome.message, hops: [] };
        return withReports(failed, sendScripts.reports);
      }
      if (outcome.kind !== 'token') return outcome;
      const value = outcome.token.accessToken;
      accessToken = secretText(value, ACCESS_TOKEN);
      moreSecrets.push({ name: ACCESS_TOKEN, value });
    }
    const prepared = signIn ? prepareRequest(request, scope, accessToken) : checked;
    if (!prepared.ok) return { kind: 'problems', problems: prepared.problems };
    const marked = sendScripts.marked(prepared.request);
    let headers: readonly ScriptHeader[] = [];
    const id = randomUUID();
    if (sendId !== undefined) {
      const secrets = () => [...moreSecrets, ...sendScripts.unsavedSecrets()];
      deps.liveSends.open(id, {
        sendId,
        opened,
        name: sending.name,
        scope: () => sendScripts.scope(),
        secrets
      });
    }
    const outcome = await deps
      .sendThroughEngine(
        {
          ...marked,
          id,
          isWatched: sendId !== undefined,
          takeHeaders: isBlankScript(scripts.after?.text) ? undefined : taken => (headers = taken),
          settings: request.settings,
          opened,
          // Only where the user knows that they go: the card for another server does not name them.
          usesCookies: shown?.goesToKnownOrigin !== false,
          staysAtOrigin: approve !== undefined,
          maxBodyBytes: replyLimitOf(sending),
          downloadTo,
          moreSecrets: [...moreSecrets, ...sendScripts.unsavedSecrets()],
          checks: sending.checks && prepareChecks(sending.checks, scope),
          captures: capturesOf(sending, opened),
          name: sending.name
        },
        turn
      )
      .finally(() => deps.liveSends.close(id));
    noteCaptures?.(outcome);
    await recordEnd?.(outcome);
    const scripted = await withReply(
      withReports(outcome, sendScripts.reports),
      reply => sendScripts.after(before, reply, headers),
      { signal: turn.signal, discard: deps.engine.discard }
    );
    const checkedOutcome = await withDatabaseChecks(
      withReports(scripted, sendScripts.reports),
      // Only for a user who looks: nobody agreed to a query of an unattended request.
      (approve === undefined && sending.checks) || [],
      () => ({
        scope: sendScripts.scope(),
        ...secretsOf(deps.captured, opened, [...moreSecrets, ...sendScripts.unsavedSecrets()])
      }),
      {
        runQuery: deps.runQuery,
        onAsking: sendId === undefined ? undefined : status => deps.onAsking({ sendId, status }),
        discard: deps.engine.discard,
        signal: turn.signal
      }
    );
    return signIn ? withRefusedSignIn(checkedOutcome) : checkedOutcome;
  }

  const run = notingCaptures(sendOne, deps.captured);

  return {
    send: async (sending, chooseFile) =>
      sends.start(sending.sendId, async turn => {
        try {
          return await run(sending, turn, { sendId: sending.sendId, chooseFile });
        } catch (err) {
          if (turn.signal.aborted) return { kind: 'cancelled' };
          throw err;
        }
      }),
    answer: async ({ sendId, ...answer }) => sends.answer(sendId, answer),
    sendUnattended: (sending, options) => sendUnattended(run, sending, options),
    sendInRun: (sending, inRun) => run(sending, inRun.turn, { inRun, outdated: inRun.outdated }),
    cancel: sendId => sends.cancel(sendId),
    cancelAll: () => sends.cancelAll(),

    test: (environment, grantedFiles) => testEnvironment(environment, grantedFiles, deps),

    preview: async previewed =>
      previewOf(await open(previewed), previewed.requestId, deps.grantedFiles)
  };
}
