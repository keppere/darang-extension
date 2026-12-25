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
import { fillProblemText } from '../shared/fillProblemText';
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
  HttpSendOutcome,
  HttpSendRequest,
  RequestProblem,
  ShownHeader
} from '../shared/send.types';
import { tokenSignInOf } from '../shared/signIn';
import { createVariableScope, type VariableScope } from '../shared/variables';
import { prepareCaptures, prepareChecks } from '../shared/checks/prepareChecks';
import type { CapturedValues } from './capturedValues';
import { withDatabaseChecks, type RunReadOnlyQuery } from './checks/databaseChecks';
import { Conversations, type Turn } from './conversations';
import type { EngineClient } from './engineClient';
import type { FinalOutcome, OpenEnvironment, SendThroughEngine } from './exchange';
import type { RequestHistory } from './requestHistory';
import { ACCESS_TOKEN, effectiveAuth, type SignIns } from './signIn';

const TEST_TIMEOUT_MS = 15_000;
/** A test looks at the status only. */
const MAX_TEST_BYTES = 64 * 1024;

/** Stands for a token while a request is checked or shown. */
const PLACEHOLDER_TOKEN = secretText('token', ACCESS_TOKEN);

const NOBODY_TO_ASK: Turn = {
  signal: new AbortController().signal,
  ask: async () => ({ isAllowed: false })
};

export interface RequestRunnerDeps {
  engine: Pick<EngineClient, 'discard'>;
  sendThroughEngine: SendThroughEngine;
  signIns: Pick<SignIns, 'accessToken'>;
  openEnvironment(id: string): Promise<HttpEnvironment>;
  history: RequestHistory;
  captured: Pick<CapturedValues, 'valuesOf' | 'secretsOf'>;
  /** Asks a saved connection, for the checks that look into a database. */
  runQuery: RunReadOnlyQuery;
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
}

/** One request of a run. */
export interface SendInRun {
  turn: Turn;
  /** As it was when the run began: what the user agreed to is what is sent. */
  opened: OpenEnvironment | undefined;
  /** The columns of the iteration's row. */
  row: ReadonlyMap<string, string | undefined> | undefined;
}

/** Resolves to a path the user picked in the system's dialog. */
export type ChooseFile = () => Promise<string | undefined>;

type RunOptions = Partial<Omit<UnattendedSend, 'signal'>> & {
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
  opened: OpenEnvironment | undefined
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
    secrets: [...new Set([...names, ...(signing?.secrets ?? [])])],
    goesToKnownOrigin: opened !== undefined && allowedOriginsOf(opened.environment).has(origin)
  };
}

/** Of a request that was sent with a token. */
const withRefusedSignIn = (outcome: FinalOutcome): FinalOutcome =>
  outcome.kind === 'reply' && outcome.reply.status === 401
    ? { ...outcome, reply: { ...outcome.reply, isSignInRefused: true } }
    : outcome;

type KeptValues = RequestRunnerDeps['captured'];

function scopeOf(
  kept: KeptValues,
  opened: OpenEnvironment | undefined,
  variables: HttpSendRequest['collectionVariables'],
  inRun?: SendInRun
): VariableScope {
  return createVariableScope({
    run: inRun?.row,
    captured: opened && kept.valuesOf(opened.id),
    environment: opened?.environment,
    collection: { variables }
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

/** Fills requests in and hands them to the engine. What it returns to the window holds no secret. */
export function createRequestRunner(deps: RequestRunnerDeps): RequestRunner {
  const sends = new Conversations<FinalOutcome>();

  async function openSaved(id: string | undefined): Promise<OpenEnvironment | undefined> {
    return id ? { id, environment: await deps.openEnvironment(id) } : undefined;
  }

  async function open(
    { environmentId, request, collectionVariables }: Omit<HttpSendRequest, 'sendId'>,
    inRun?: SendInRun
  ) {
    const opened = inRun ? inRun.opened : await openSaved(environmentId);
    const environment = opened?.environment;
    const captured = opened && deps.captured.valuesOf(opened.id);
    return {
      opened,
      captured,
      scope: scopeOf(deps.captured, opened, collectionVariables, inRun),
      request: { ...request, auth: effectiveAuth(request.auth, environment) }
    };
  }

  /** The files of a body, and the certificates of an environment, that nobody picked here. */
  function fileProblems(
    requestId: string | undefined,
    body: HttpRequestTemplate['body'],
    opened: OpenEnvironment | undefined
  ): RequestProblem[] {
    const granted = requestId ? deps.grantedFiles.ofRequest(requestId) : [];
    const ofBody = ungrantedFiles(body, granted).map((path): RequestProblem => ({
      kind: 'file-not-picked',
      path,
      place: 'body'
    }));
    if (!opened) return ofBody;
    const picked = deps.grantedFiles.ofEnvironment(opened.id);
    return [...ofBody, ...certificateProblems(opened.environment.network, picked)];
  }

  async function run(
    sending: Omit<HttpSendRequest, 'sendId'>,
    turn: Turn,
    { chooseFile, approve, isRecorded = true, inRun }: RunOptions = {}
  ): Promise<FinalOutcome> {
    const { requestId } = sending;
    const { opened, scope, request } = await open(sending, inRun);
    turn.signal.throwIfAborted();
    const problems = fileProblems(requestId, request.body, opened);
    const signIn = tokenSignInOf(request);
    // Everything else must be right before a token is asked for.
    const checked = prepareRequest(request, scope, signIn && PLACEHOLDER_TOKEN);
    if (!checked.ok) return { kind: 'problems', problems: [...checked.problems, ...problems] };
    if (problems.length > 0) return { kind: 'problems', problems };
    const shown = approve && shownRequest(checked.request, opened);
    if (shown && !(await approve(shown))) return { kind: 'cancelled' };
    turn.signal.throwIfAborted();

    const downloadTo = await chooseFile?.();
    turn.signal.throwIfAborted();
    if (chooseFile && downloadTo === undefined) return { kind: 'cancelled' };

    const recordEnd = isRecorded && !inRun ? deps.history.start(sending) : undefined;
    let accessToken: MarkedText | undefined;
    const moreSecrets: SecretValue[] = [];
    if (signIn) {
      const outcome = await deps.signIns.accessToken({ auth: signIn, opened, scope }, turn);
      if (outcome.kind === 'failed') return { kind: 'failed', message: outcome.message, hops: [] };
      if (outcome.kind !== 'token') return outcome;
      const value = outcome.token.accessToken;
      accessToken = secretText(value, ACCESS_TOKEN);
      moreSecrets.push({ name: ACCESS_TOKEN, value });
    }
    const prepared = signIn ? prepareRequest(request, scope, accessToken) : checked;
    if (!prepared.ok) return { kind: 'problems', problems: prepared.problems };
    const outcome = await deps.sendThroughEngine(
      {
        request: prepared.request,
        settings: request.settings,
        opened,
        // Only where the user knows that they go: the card for another server does not name them.
        usesCookies: shown?.goesToKnownOrigin !== false,
        staysAtOrigin: approve !== undefined,
        maxBodyBytes: clamp(
          sending.maxBodyBytes ?? DEFAULT_REPLY_BYTES,
          MIN_REPLY_BYTES,
          MAX_REPLY_BYTES
        ),
        downloadTo,
        moreSecrets,
        checks: sending.checks && prepareChecks(sending.checks, scope),
        captures:
          sending.captures &&
          prepareCaptures(sending.captures, {
            environment: opened?.environment,
            collectionVariables: sending.collectionVariables
          }),
        name: sending.name
      },
      turn
    );
    await recordEnd?.(outcome);
    const checkedOutcome = await withDatabaseChecks(
      outcome,
      // Only for a user who looks: nobody agreed to a query of an unattended request.
      (approve === undefined && sending.checks) || [],
      () => ({
        scope: scopeOf(deps.captured, opened, sending.collectionVariables, inRun),
        ...secretsOf(deps.captured, opened, moreSecrets),
        signal: turn.signal
      }),
      { runQuery: deps.runQuery, discard: deps.engine.discard }
    );
    return signIn ? withRefusedSignIn(checkedOutcome) : checkedOutcome;
  }

  return {
    send: async (sending, chooseFile) =>
      sends.start(sending.sendId, async turn => {
        try {
          return await run(sending, turn, { chooseFile });
        } catch (err) {
          if (turn.signal.aborted) return { kind: 'cancelled' };
          throw err;
        }
      }),
    answer: async ({ sendId, ...answer }) => sends.answer(sendId, answer),
    async sendUnattended(sending, { signal, approve, isRecorded }) {
      let approvedOrigin: string | undefined;
      const turn: Turn = {
        signal,
        ask: async ({ origin, isRedirect }) => ({
          isAllowed: !isRedirect && origin === approvedOrigin
        })
      };
      try {
        return await run(sending, turn, {
          isRecorded,
          async approve(request) {
            if (!(await approve(request))) return false;
            approvedOrigin = request.origin;
            return true;
          }
        });
      } catch (err) {
        if (signal.aborted) return { kind: 'cancelled' };
        throw err;
      }
    },
    sendInRun: (sending, inRun) => run(sending, inRun.turn, { inRun }),
    cancel: sendId => sends.cancel(sendId),
    cancelAll: () => sends.cancelAll(),

    async test(environment, grantedFiles) {
      const template = { method: 'GET', url: '{{baseUrl}}', params: [], headers: [] };
      if (environment.baseUrl === '') return { success: false, error: 'Enter a base URL to test.' };
      const prepared = prepareRequest(template, createVariableScope({ environment }));
      const [problem] = prepared.ok
        ? certificateProblems(environment.network, grantedFiles)
        : prepared.problems;
      if (problem) return { success: false, error: fillProblemText(problem) };
      if (!prepared.ok) return { success: false, error: 'This environment cannot be tested.' };
      const outcome = await deps.sendThroughEngine(
        {
          request: prepared.request,
          settings: { timeoutMs: TEST_TIMEOUT_MS, followRedirects: false },
          opened: { id: '', environment },
          usesCookies: false,
          maxBodyBytes: MAX_TEST_BYTES
        },
        NOBODY_TO_ASK
      );
      if (outcome.kind === 'failed') return { success: false, error: outcome.message };
      if (outcome.kind !== 'reply') return { success: false, error: 'The test did not finish.' };
      const { replyId, status, statusText, timings } = outcome.reply;
      deps.engine.discard([replyId]);
      return {
        success: true,
        latencyMs: Math.round(timings.total),
        note: `The server answered ${`${status} ${statusText}`.trim()}.`
      };
    },

    async preview(previewed) {
      const { opened, captured, scope, request } = await open(previewed);
      const token = tokenSignInOf(request) && PLACEHOLDER_TOKEN;
      const prepared = prepareRequest(request, scope, token);
      const problems = fileProblems(previewed.requestId, request.body, opened);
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
  };
}
