import { randomUUID } from 'node:crypto';
import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import { bestEffort } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import {
  connectionOptions,
  environmentSecretValues,
  type HttpEnvironment
} from '../shared/environment';
import { maskHeader } from '../shared/headers';
import { maskMarked, secretNamesIn } from '../shared/markedText';
import { allowedOriginsOf, secretsToApprove } from '../shared/origins';
import { fillProblemText } from '../shared/fillProblemText';
import { shownBody, textsOf } from '../shared/requestBody';
import { ungrantedCertificates, ungrantedFiles } from '../shared/fileGrants';
import { prepareRequest, type Prepared, type PreparedRequest } from '../shared/prepareRequest';
import type {
  HttpAnswer,
  HttpAsk,
  HttpPreview,
  HttpSendOutcome,
  HttpSendRequest,
  RequestProblem
} from '../shared/send.types';
import { createVariableScope } from '../shared/variables';
import type { HttpRequestSettings } from '../shared/collection.types';
import type { EngineRequest } from './engine/protocol';
import type { EngineClient } from './engineClient';

const TEST_TIMEOUT_MS = 15_000;
/** A test looks at the status only. */
const MAX_TEST_BYTES = 64 * 1024;

export const MAX_BODY_BYTES = 200 * 1024 * 1024;

export interface RequestRunnerDeps {
  engine: Pick<EngineClient, 'call' | 'cancel' | 'discard'>;
  openEnvironment(id: string): Promise<HttpEnvironment>;
  /** The files the user picked on this device: for a request's body, and for an environment's certificates. */
  grantedFiles: {
    ofRequest(requestId: string): string[];
    ofEnvironment(environmentId: string): string[];
  };
  allowOrigin(environmentId: string, origin: string): Promise<void>;
  userAgent: string;
  log: Pick<Logger, 'debug'>;
}

export interface RequestRunner {
  send(request: HttpSendRequest): Promise<HttpSendOutcome>;
  answer(answer: HttpAnswer): Promise<HttpSendOutcome>;
  cancel(sendId: string): void;
  preview(request: Omit<HttpSendRequest, 'sendId'>): Promise<HttpPreview>;
  /** Whether anything answers at an environment's base URL. */
  test(
    environment: HttpEnvironment,
    grantedFiles: readonly string[]
  ): Promise<ConnectionTestResult>;
}

interface RunningSend {
  environmentId?: string;
  isCancelled: boolean;
  /** What it waits for, when it is paused. */
  question?: HttpAsk;
}

/** Fills requests in and hands them to the engine. What it returns to the window holds no secret. */
export function createRequestRunner(deps: RequestRunnerDeps): RequestRunner {
  const { engine } = deps;
  const sends = new Map<string, RunningSend>();

  async function prepare({
    environmentId,
    request,
    collectionVariables
  }: Omit<HttpSendRequest, 'sendId'>): Promise<{
    environment?: HttpEnvironment;
    prepared: Prepared;
  }> {
    const environment = environmentId ? await deps.openEnvironment(environmentId) : undefined;
    const scope = createVariableScope({
      environment,
      collection: { variables: collectionVariables }
    });
    return { environment, prepared: prepareRequest(request, scope) };
  }

  function engineRequest(
    request: PreparedRequest,
    settings: HttpRequestSettings | undefined,
    environment: HttpEnvironment | undefined,
    maxBodyBytes: number
  ): EngineRequest {
    return {
      request,
      connection: connectionOptions(settings, environment),
      allowedOrigins: environment ? [...allowedOriginsOf(environment)] : [],
      secrets: environment ? environmentSecretValues(environment) : [],
      maxBodyBytes,
      userAgent: deps.userAgent
    };
  }

  const certificateProblems = (
    environment: HttpEnvironment | undefined,
    granted: readonly string[]
  ): RequestProblem[] =>
    environment
      ? ungrantedCertificates(environment.network, granted).map(path => ({
          kind: 'file-not-picked',
          path,
          place: 'environment'
        }))
      : [];

  /** Waits for the next outcome of a send. A paused one stays known, for its answer. */
  async function nextOutcome(
    sendId: string,
    send: RunningSend,
    next: () => Promise<HttpSendOutcome>
  ): Promise<HttpSendOutcome> {
    let isPaused = false;
    try {
      const outcome = await next();
      if (send.isCancelled) {
        // It was cancelled while this was on its way, and nobody will ask for the body.
        if (outcome.kind === 'reply') engine.discard([outcome.reply.replyId]);
        return { kind: 'cancelled' };
      }
      if (outcome.kind === 'ask') {
        isPaused = true;
        send.question = outcome.ask;
      }
      return outcome;
    } finally {
      if (!isPaused) sends.delete(sendId);
    }
  }

  return {
    async send(sending) {
      const { sendId, environmentId } = sending;
      if (sends.has(sendId)) throw new Error('This request is already being sent.');
      const send: RunningSend = { environmentId, isCancelled: false };
      sends.set(sendId, send);
      return nextOutcome(sendId, send, async () => {
        const { requestId, request } = sending;
        const granted = requestId ? deps.grantedFiles.ofRequest(requestId) : [];
        const files = ungrantedFiles(request.body, granted).map((path): RequestProblem => {
          return { kind: 'file-not-picked', path, place: 'body' };
        });
        const { environment, prepared } = await prepare(sending);
        const { environmentId } = sending;
        const environmentGrants = environmentId
          ? deps.grantedFiles.ofEnvironment(environmentId)
          : [];
        files.push(...certificateProblems(environment, environmentGrants));
        if (send.isCancelled) return { kind: 'cancelled' };
        if (!prepared.ok) return { kind: 'problems', problems: [...prepared.problems, ...files] };
        if (files.length > 0) return { kind: 'problems', problems: files };
        const { settings } = request;
        return engine.call('send', {
          sendId,
          request: {
            ...engineRequest(prepared.request, settings, environment, MAX_BODY_BYTES),
            cookieJarId: environmentId
          }
        });
      });
    },

    async answer({ sendId, isAllowed, shouldRemember }) {
      const send = sends.get(sendId);
      const question = send?.question;
      if (!send || !question) throw new Error('This request has ended.');
      send.question = undefined;
      const outcome = await nextOutcome(sendId, send, () =>
        engine.call('answer', { sendId, isAllowed })
      );
      // Only now: the call fails when the question was no longer open.
      const { environmentId } = send;
      if (isAllowed && shouldRemember && question.canRemember && environmentId) {
        await bestEffort(
          deps.allowOrigin(environmentId, question.origin),
          'remember an allowed origin',
          deps.log
        );
      }
      return outcome;
    },

    cancel(sendId) {
      const send = sends.get(sendId);
      if (!send) return;
      send.isCancelled = true;
      // Nothing waits for a paused one.
      if (send.question) sends.delete(sendId);
      engine.cancel(sendId);
    },

    async test(environment, grantedFiles) {
      const template = { method: 'GET', url: '{{baseUrl}}', params: [], headers: [] };
      if (environment.baseUrl === '') return { success: false, error: 'Enter a base URL to test.' };
      const prepared = prepareRequest(template, createVariableScope({ environment }));
      const [problem] = prepared.ok
        ? certificateProblems(environment, grantedFiles)
        : prepared.problems;
      if (problem) return { success: false, error: fillProblemText(problem) };
      if (!prepared.ok) return { success: false, error: 'This environment cannot be tested.' };
      const settings = { timeoutMs: TEST_TIMEOUT_MS, followRedirects: false };
      const outcome = await engine.call('send', {
        sendId: randomUUID(),
        request: engineRequest(prepared.request, settings, environment, MAX_TEST_BYTES)
      });
      if (outcome.kind === 'failed') return { success: false, error: outcome.message };
      if (outcome.kind !== 'reply') return { success: false, error: 'The test did not finish.' };
      const { replyId, status, statusText, timings } = outcome.reply;
      engine.discard([replyId]);
      return {
        success: true,
        latencyMs: Math.round(timings.total),
        note: `The server answered ${`${status} ${statusText}`.trim()}.`
      };
    },

    async preview(request) {
      const { environment, prepared } = await prepare(request);
      if (!prepared.ok) return { ok: false, problems: prepared.problems };
      const { method, url, origin, headers, body } = prepared.request;
      const names = secretNamesIn(
        url,
        ...headers.map(({ value }) => value),
        ...textsOf(body ?? [])
      );
      return {
        ok: true,
        method,
        url: maskMarked(url),
        headers: headers.map(maskHeader),
        body: body && shownBody(body),
        secretsToApprove: secretsToApprove(origin, names, {
          allowedOrigins: environment ? allowedOriginsOf(environment) : new Set()
        })
      };
    }
  };
}
