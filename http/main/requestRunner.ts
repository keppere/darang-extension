import { randomUUID } from 'node:crypto';
import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import {
  connectionOptions,
  environmentSecretValues,
  type HttpEnvironment
} from '../shared/environment';
import { maskHeader } from '../shared/headers';
import { maskMarked, secretNamesIn } from '../shared/markedText';
import { allowedOriginsOf, secretsToApprove } from '../shared/origins';
import { fillProblemText } from '../shared/fillProblemText';
import { prepareRequest, type Prepared, type PreparedRequest } from '../shared/prepareRequest';
import type {
  HttpAnswer,
  HttpPreview,
  HttpSendOutcome,
  HttpSendRequest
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
  allowOrigin(environmentId: string, origin: string): Promise<void>;
  userAgent: string;
}

export interface RequestRunner {
  send(request: HttpSendRequest): Promise<HttpSendOutcome>;
  answer(answer: HttpAnswer): Promise<HttpSendOutcome>;
  cancel(sendId: string): void;
  preview(request: Omit<HttpSendRequest, 'sendId'>): Promise<HttpPreview>;
  /** Whether anything answers at an environment's base URL. */
  test(environment: HttpEnvironment): Promise<ConnectionTestResult>;
}

/** Fills requests in and hands them to the engine. What it returns to the window holds no secret. */
export function createRequestRunner(deps: RequestRunnerDeps): RequestRunner {
  const { engine } = deps;
  /** Sends that are being prepared, and whether each was cancelled meanwhile. */
  const preparing = new Map<string, { isCancelled: boolean }>();
  /** The question each paused send waits with. */
  const questions = new Map<
    string,
    { environmentId?: string; origin: string; canRemember: boolean }
  >();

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

  function noteQuestion(
    sendId: string,
    environmentId: string | undefined,
    outcome: HttpSendOutcome
  ): HttpSendOutcome {
    if (outcome.kind === 'ask') questions.set(sendId, { environmentId, ...outcome.ask });
    else questions.delete(sendId);
    return outcome;
  }

  return {
    async send(sending) {
      const { sendId, environmentId } = sending;
      if (preparing.has(sendId)) throw new Error('This request is already being sent.');
      const state = { isCancelled: false };
      preparing.set(sendId, state);
      let filled: Awaited<ReturnType<typeof prepare>>;
      try {
        filled = await prepare(sending);
      } finally {
        preparing.delete(sendId);
      }
      if (state.isCancelled) return { kind: 'cancelled' };
      const { environment, prepared } = filled;
      if (!prepared.ok) return { kind: 'problems', problems: prepared.problems };
      const outcome = await engine.call('send', {
        sendId,
        request: engineRequest(
          prepared.request,
          sending.request.settings,
          environment,
          MAX_BODY_BYTES
        )
      });
      return noteQuestion(sendId, environmentId, outcome);
    },

    async answer({ sendId, isAllowed, remember }) {
      const question = questions.get(sendId);
      if (!question) throw new Error('This request has ended.');
      questions.delete(sendId);
      const { environmentId, origin, canRemember } = question;
      if (isAllowed && remember && canRemember && environmentId) {
        await deps.allowOrigin(environmentId, origin);
      }
      const outcome = await engine.call('answer', { sendId, isAllowed });
      return noteQuestion(sendId, environmentId, outcome);
    },

    cancel(sendId) {
      const state = preparing.get(sendId);
      if (state) state.isCancelled = true;
      questions.delete(sendId);
      engine.cancel(sendId);
    },

    async test(environment) {
      const template = { method: 'GET', url: '{{baseUrl}}', params: [], headers: [] };
      if (environment.baseUrl === '') return { success: false, error: 'Enter a base URL to test.' };
      const prepared = prepareRequest(template, createVariableScope({ environment }));
      if (!prepared.ok) return { success: false, error: fillProblemText(prepared.problems[0]) };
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
        ...(body ? [body] : [])
      );
      return {
        ok: true,
        method,
        url: maskMarked(url),
        headers: headers.map(maskHeader),
        body: body && maskMarked(body),
        secretsToApprove: secretsToApprove(origin, names, {
          allowedOrigins: environment ? allowedOriginsOf(environment) : new Set()
        })
      };
    }
  };
}
